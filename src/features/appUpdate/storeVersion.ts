// The App Store's current version of RoadWise, for the update alert (AppUpdatePrompt).
//
// The version on the phone comes from the installed app itself (expo-application's
// nativeApplicationVersion, the build's CFBundleShortVersionString), never from the JS bundle: an
// over-the-air update changes the JS but not the build, so only the build says what the App Store
// would replace. The store's version comes from Apple's public lookup (itunes.apple.com/lookup), one
// small GET that never touches RoadWise's servers, and is kept on the phone for STORE_CHECK_MS.
import { compareVersions } from '@/features/auth/version';

/** RoadWise's App Store id (App Store Connect app 6837878500), used when a lookup gives none. */
export const APP_STORE_ID = '6837878500';
/** How long a store version read from Apple stays good on the phone (6 h). */
export const STORE_CHECK_MS = 6 * 60 * 60 * 1000;
/** Back in front after at least this long in the background (30 min) counts as opening RoadWise. */
export const OPEN_GAP_MS = 30 * 60 * 1000;
/** The alert waits this long after an open, so it never lands on the launch screen (1.5 s). */
export const PROMPT_DELAY_MS = 1500;
/** A lookup that takes longer than this is given up (10 s). */
export const LOOKUP_TIMEOUT_MS = 10_000;
/** AsyncStorage key of the last store version read. */
export const STORE_CACHE_KEY = 'roadwise.appUpdate.store.v1';

export interface StoreRelease {
  /** The App Store's version, `d.d.d`. */
  version: string;
  /** The App Store id, for the store link. */
  appId: string;
  /** When it was read from Apple (epoch ms). */
  fetchedAt: number;
}

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export type FetchFn = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

export interface StoreDeps {
  fetch: FetchFn;
  storage: KeyValueStore;
  now: () => number;
  /** The installed app's bundle id, `com.lurp.safedrive`. */
  bundleId: string;
  /** The App Store country to ask, two lowercase letters. */
  country: string;
}

const readable = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(compareVersions(v, v));

/** The two-letter region of a locale such as `en-US` (lowercase), or `us` when it has none. */
export function regionOf(locale: string | null | undefined): string {
  const m = /[-_]([A-Za-z]{2})(?:$|[-_])/.exec(locale ?? '');
  return m?.[1] ? m[1].toLowerCase() : 'us';
}

/** The version and id from a lookup answer, or null when it has no readable `d.d.d` version. */
export function parseLookup(body: unknown): { version: string; appId: string } | null {
  if (typeof body !== 'object' || body === null) return null;
  const results = (body as { results?: unknown }).results;
  if (!Array.isArray(results) || results.length === 0) return null;
  const first: unknown = results[0];
  if (typeof first !== 'object' || first === null) return null;
  const { version, trackId } = first as { version?: unknown; trackId?: unknown };
  if (!readable(version)) return null;
  const appId = typeof trackId === 'number' && Number.isInteger(trackId) && trackId > 0 ? String(trackId) : APP_STORE_ID;
  return { version, appId };
}

async function lookupIn(deps: StoreDeps, country: string): Promise<{ version: string; appId: string } | null> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), LOOKUP_TIMEOUT_MS);
  try {
    // The time in the query keeps Apple's CDN from answering with a copy hours old.
    const url = `https://itunes.apple.com/lookup?bundleId=${encodeURIComponent(deps.bundleId)}&country=${country}&t=${deps.now()}`;
    const res = await deps.fetch(url, controller ? { signal: controller.signal } : undefined);
    if (!res.ok) return null;
    return parseLookup(await res.json());
  } finally {
    clearTimeout(timer);
  }
}

/** Asks Apple for the store's version: the phone's country first, then the US store. Never rejects. */
export async function lookupStoreRelease(deps: StoreDeps): Promise<{ version: string; appId: string } | null> {
  try {
    const found = await lookupIn(deps, deps.country);
    if (found || deps.country === 'us') return found;
    return await lookupIn(deps, 'us');
  } catch {
    return null;
  }
}

async function readCache(storage: KeyValueStore): Promise<StoreRelease | null> {
  try {
    const raw = await storage.getItem(STORE_CACHE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoreRelease>;
    if (!readable(v.version) || typeof v.appId !== 'string' || typeof v.fetchedAt !== 'number' || !Number.isFinite(v.fetchedAt)) return null;
    return { version: v.version, appId: v.appId, fetchedAt: v.fetchedAt };
  } catch {
    return null;
  }
}

/**
 * The store's version: the one kept on the phone while it is under STORE_CHECK_MS old, otherwise a
 * fresh lookup (kept for next time). A lookup that fails falls back on the kept one, however old.
 * Never rejects.
 */
export async function storeRelease(deps: StoreDeps): Promise<StoreRelease | null> {
  const now = deps.now();
  const kept = await readCache(deps.storage);
  if (kept && kept.fetchedAt <= now && now - kept.fetchedAt < STORE_CHECK_MS) return kept;
  const found = await lookupStoreRelease(deps);
  if (!found) return kept;
  const fresh: StoreRelease = { ...found, fetchedAt: now };
  try {
    await deps.storage.setItem(STORE_CACHE_KEY, JSON.stringify(fresh));
  } catch {
    // Not kept: the next open asks Apple again.
  }
  return fresh;
}

/**
 * The installed app is older than the store's. False when either version is unknown or unreadable,
 * and when the phone has a newer build than the store (TestFlight, or a release still rolling out).
 */
export function isOutdated(installed: string | null | undefined, store: string | null | undefined): boolean {
  if (typeof installed !== 'string' || typeof store !== 'string') return false;
  const c = compareVersions(installed, store);
  return !Number.isNaN(c) && c < 0;
}

/** The App Store app's page for RoadWise, then the same page on the web. */
export const storeLinks = (appId: string): [string, string] => [
  `itms-apps://apps.apple.com/app/id${appId}`,
  `https://apps.apple.com/app/id${appId}`,
];
