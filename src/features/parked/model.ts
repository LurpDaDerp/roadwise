// "Where did I park?" (both phones): only drives the car was surely in count, those with the car
// connected (a paired car connected for most of it, or a paired car or CarPlay that disconnected in
// it). The car is where the phone was the moment it disconnected in the latest such drive, else
// where that drive ended. Home
// shows the card while that drive ended away from the saved Home, until the driver finds the car
// (Done), closes the card (✕) or drives again. Pure, but for the reads and a tiny process-local
// signal raised when the card is closed, so a Home already on screen hides it at once.
import { createSettingsRepo, type Db } from '@/data/db';
import { readPlaces } from '@/features/places/model';
import { haversineMeters, type LatLng } from '@/lib/geo';

/** Settings: the drive whose parked spot the driver found or closed (cleared at sign-out). */
export const PARKED_DONE_KEY = 'parked.done';
/**
 * Settings: where the phone was the moment the paired car or CarPlay disconnected in a drive (the
 * drive host writes it as it happens, `CarLeft`); it counts while that drive is kept and no later
 * kept drive had the car, so a drive cancelled as "Not driving" leaves no spot (cleared at sign-out).
 */
export const PARKED_CAR_LEFT_KEY = 'parked.carLeft';
/** The phone's fix nearest the disconnect counts when it is this close to it in time. */
export const CAR_LEFT_FIX_MS = 15_000;
/** An end this close to the saved Home counts as Home, whatever its label says. */
export const PARKED_HOME_M = 40;
/** At the car: this close (20 ft)… */
export const ARRIVE_M = 6.1;
/** …or this close when the phone's own fix is no sharper than the distance (GPS beside a car is rarely better than a few metres). */
export const ARRIVE_LOOSE_M = 12;

export interface ParkedSpot {
  lat: number;
  lng: number;
  /** When the drive ended (epoch ms). */
  parkedAt: number;
  /** The drive's end label (a place name, a street, a district), or null. */
  label: string | null;
  /** The drive it parked at the end of. */
  driveId: string;
}

/** The paired car or CarPlay disconnected in drive `driveId` at `at` (epoch ms), the phone's fix nearest then at `fixAt`. */
export interface CarLeft {
  driveId: string;
  at: number;
  lat: number;
  lng: number;
  fixAt: number;
}

/** A stored `CarLeft`, or null when it is not one. Pure. */
export function parseCarLeft(v: unknown): CarLeft | null {
  if (v === null || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.driveId !== 'string' || o.driveId === '' || !finite(o.at) || !finite(o.fixAt)) return null;
  if (!finite(o.lat) || !finite(o.lng) || Math.abs(o.lat) > 90 || Math.abs(o.lng) > 180) return null;
  return { driveId: o.driveId, at: o.at, lat: o.lat, lng: o.lng, fixAt: o.fixAt };
}

/**
 * The fix to keep for a disconnect at `at`: `next` when it is within `CAR_LEFT_FIX_MS` of it and
 * nearer in time than `kept` (null: none yet). Pure.
 */
export function nearerFix<T extends { ts: number }>(kept: T | null, next: T, at: number): T | null {
  const gap = Math.abs(next.ts - at);
  if (gap > CAR_LEFT_FIX_MS) return kept;
  return kept === null || gap < Math.abs(kept.ts - at) ? next : kept;
}

/** The disconnect's spot, kept for its drive (the drive host, as it happens). A write that fails says nothing. */
export async function saveCarLeft(db: Db, left: CarLeft): Promise<void> {
  await createSettingsRepo(db).set(PARKED_CAR_LEFT_KEY, left);
}

/** The car came back in drive `driveId`: its disconnect's spot goes (another drive's stays). */
export async function clearCarLeft(db: Db, driveId: string): Promise<void> {
  const settings = createSettingsRepo(db);
  const left = parseCarLeft(await settings.get<unknown>(PARKED_CAR_LEFT_KEY));
  if (left !== null && left.driveId === driveId) await settings.remove(PARKED_CAR_LEFT_KEY);
}

/** Where the car is, from the latest kept drive's end: the disconnect's spot instead when it was saved in that drive. Pure. */
export function withCarLeft(spot: ParkedSpot | null, left: CarLeft | null): ParkedSpot | null {
  if (spot === null || left === null || left.driveId !== spot.driveId) return spot;
  return { ...spot, lat: left.lat, lng: left.lng };
}

interface LastEnd {
  client_trip_id: unknown;
  ended_at: unknown;
  end_lat_full: unknown;
  end_lng_full: unknown;
  end_lat: unknown;
  end_lng: unknown;
  to_place: unknown;
  to_label: unknown;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Where the latest kept drive's row ended, wherever that was, or null with no usable end point. Pure. */
export function endSpotFrom(row: LastEnd | null): ParkedSpot | null {
  if (row === null) return null;
  const id = row.client_trip_id;
  if (typeof id !== 'string' || id === '' || !finite(row.ended_at)) return null;
  const lat = finite(row.end_lat_full) ? row.end_lat_full : row.end_lat;
  const lng = finite(row.end_lng_full) ? row.end_lng_full : row.end_lng;
  if (!finite(lat) || !finite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const label = typeof row.to_label === 'string' && row.to_label.trim() !== '' ? row.to_label.trim() : null;
  return { lat, lng, parkedAt: row.ended_at, label, driveId: id };
}

/**
 * The spot for Home's card, from the latest kept drive with the car connected's row (a passenger ride or a drive still
 * recording is never one): null when it ended at Home (its saved place, or within 40 m of it), has
 * no end point, or is the one already done. `left`: the disconnect's spot, used when it is that drive's. Pure.
 */
export function spotFrom(row: LastEnd | null, home: LatLng | null, done: string | null, left: CarLeft | null = null): ParkedSpot | null {
  const spot = withCarLeft(endSpotFrom(row), left);
  if (spot === null || row === null || spot.driveId === done) return null;
  if (row.to_place === 'home') return null;
  if (home !== null && haversineMeters(home, spot) <= PARKED_HOME_M) return null;
  return spot;
}

/**
 * The car's spot now, or null (see `spotFrom`): only from a kept drive with the car connected, none
 * without one. With `always` (Settings › Your car), where the latest such drive left the car, at Home or done or not. A read that fails says none.
 */
export async function readParkedSpot(db: Db, always = false): Promise<ParkedSpot | null> {
  const settings = createSettingsRepo(db);
  const left = parseCarLeft(await settings.get<unknown>(PARKED_CAR_LEFT_KEY).catch(() => null));
  // Only a drive with the car connected: its paired car for most of it, or the car's disconnect in it.
  const { rows } = await db.execute(
    `SELECT client_trip_id, ended_at, end_lat_full, end_lng_full, end_lat, end_lng, to_place, to_label
       FROM trips
      WHERE status IN ('pending', 'scored', 'unscored', 'failed') AND ended_at IS NOT NULL
        AND (car_uid IS NOT NULL OR client_trip_id = ?)
      ORDER BY ended_at DESC
      LIMIT 1`,
    [left?.driveId ?? '']
  );
  const row = (rows[0] as LastEnd | undefined) ?? null;
  if (row === null) return null;
  if (always) return withCarLeft(endSpotFrom(row), left);
  const [places, done] = await Promise.all([readPlaces(settings).catch(() => []), settings.get<unknown>(PARKED_DONE_KEY)]);
  const home = places.find((p) => p.kind === 'home') ?? null;
  return spotFrom(row, home === null ? null : { lat: home.lat, lng: home.lng }, typeof done === 'string' ? done : null, left);
}

/** The driver found the car, or closed the card: no card for this drive again. */
export async function markParkedDone(db: Db, driveId: string): Promise<void> {
  await createSettingsRepo(db).set(PARKED_DONE_KEY, driveId);
  parkedChanged();
}

/**
 * At the car: within 20 ft, or within 12 m when the phone's fix is no sharper than that distance.
 * `accuracyM` is the fix's horizontal accuracy (null: unknown). Pure.
 */
export function arrived(distanceM: number, accuracyM: number | null): boolean {
  if (distanceM <= ARRIVE_M) return true;
  return distanceM <= ARRIVE_LOOSE_M && accuracyM !== null && accuracyM >= distanceM;
}

export interface WalkDistance {
  value: string;
  /** The short unit under the number: ft, mi, m or km. */
  unit: 'ft' | 'mi' | 'm' | 'km';
  /** The unit spelled out, for a screen reader. */
  unitWord: string;
}

const FEET_PER_M = 3.28084;
const round10 = (v: number): number => Math.round(v / 10) * 10;

/**
 * The distance to the car in the driver's units: feet under 1,000 ft (to the foot under 100, else
 * to 10), then miles (one decimal under 10); metres under 1,000 m (the same steps), then
 * kilometres. Pure.
 */
export function walkDistance(meters: number, units: 'mi' | 'km'): WalkDistance {
  const m = Math.max(0, meters);
  if (units === 'km') {
    if (m < 999.5) {
      const v = m < 100 ? Math.round(m) : round10(m);
      if (v < 1000) return { value: String(v), unit: 'm', unitWord: v === 1 ? 'meter' : 'meters' };
    }
    const km = m / 1000;
    return { value: km < 9.95 ? km.toFixed(1) : String(Math.round(km)), unit: 'km', unitWord: 'kilometers' };
  }
  const ft = m * FEET_PER_M;
  if (ft < 999.5) {
    const v = ft < 100 ? Math.round(ft) : round10(ft);
    if (v < 1000) return { value: String(v), unit: 'ft', unitWord: v === 1 ? 'foot' : 'feet' };
  }
  const mi = m / 1609.344;
  return { value: mi < 9.95 ? mi.toFixed(1) : String(Math.round(mi)), unit: 'mi', unitWord: 'miles' };
}

export interface WalkRegion {
  latitude: number;
  longitude: number;
  latitudeDelta: number;
  longitudeDelta: number;
}

/** The map is never closer than this span (about 75 m top to bottom), so the car and you stay in context. */
export const WALK_MIN_DELTA = 0.00068;
/** The span is this many times the distance between you and the car: room for the buttons and the distance. */
export const WALK_SPAN = 2.6;

const cosLat = (lat: number): number => Math.max(0.05, Math.cos((lat * Math.PI) / 180));

/** The map's view: you and the car both in it, centred between you, square on the ground. Pure. */
export function walkRegion(you: LatLng | null, car: LatLng): WalkRegion {
  const a = you ?? car;
  const latitude = (a.lat + car.lat) / 2;
  const longitude = (a.lng + car.lng) / 2;
  const c = cosLat(latitude);
  const span = Math.max(Math.abs(a.lat - car.lat), Math.abs(a.lng - car.lng) * c);
  const latitudeDelta = Math.min(60, Math.max(WALK_MIN_DELTA, span * WALK_SPAN));
  return { latitude, longitude, latitudeDelta, longitudeDelta: latitudeDelta / c };
}

/** The map moves to `next` only when it is a real change from `shown`: zoom by 20% or more, or the centre by a fifth of the view. Pure. */
export function walkRefit(shown: WalkRegion | null, next: WalkRegion): boolean {
  if (shown === null) return true;
  const zoom = next.latitudeDelta / shown.latitudeDelta;
  if (zoom > 1.2 || zoom < 1 / 1.2) return true;
  const c = cosLat(shown.latitude);
  const moved = Math.max(Math.abs(next.latitude - shown.latitude), Math.abs(next.longitude - shown.longitude) * c);
  return moved > shown.latitudeDelta / 5;
}

const listeners = new Set<() => void>();

/** The card was closed or the car found: Home reads it again. */
export function parkedChanged(): void {
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      // A listener that throws must not keep the others from hearing it.
    }
  }
}

export function onParkedChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
