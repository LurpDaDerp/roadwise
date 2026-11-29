/** @jest-environment node */
import { limitActionable, limitShown } from '@/core/detectors/common';
import { createSupabaseSpeedLimitApi, SPEED_LIMIT_REQUEST_TIMEOUT_MS, type SpeedLimitApi } from '@/core/speedLimits/api';
import {
  createSpeedLimitClient,
  FILLING_RETRIES_MAX,
  FILLING_RETRY_MS,
  fillingRetryMs,
  MIN_MOVING_MPS,
  MISSING_RETRY_MAX_MS,
  missingRetryMs,
  SIGN_ONLY_CONFIDENCE,
  FASTER_ROAD_HEADING_TOL_DEG,
  STAY_MAX_M,
  STICKY_RADIUS_M,
  TRUNCATED_CONFIDENCE_CAP,
  TRUNCATED_TILE_TTL_MS,
  UNKNOWN_ROWS_BEFORE_POINT_LOOKUP,
  WARM_AHEAD_M,
  WARM_AROUND_M,
  WARM_REPEAT_MS,
  type SpeedLimitClient,
} from '@/core/speedLimits/client';
import { TILE_DATA_VERSION } from '@/core/speedLimits/store';
import { fillCellKey, parseTileKey, prefetchSet, tileBounds, tileFor, tileKey } from '@/core/speedLimits/tiles';
import { type LimitSegment, MAX_TILE_TTL_MS, MAX_TILES_PER_REQUEST, type PointResponse, type TileBatchResponse, TileKeysSchema } from '@/core/speedLimits/wire';
import { createSqlJsDb } from '@/data/db/__fixtures__/sqljsDriver';
import type { Db } from '@/data/db/driver';
import { migrate } from '@/data/db/migrate';
import { createTilesRepo } from '@/data/db/tiles';
import { encodePolyline } from '@/lib/polyline';
import { createPumpedTimers } from '@/lib/timers';
import { mphToMps } from '@/lib/units';

const T0 = 1_700_000_000_000;
const DAY = 24 * 3600 * 1000;
const M_PER_DEG = 111_320;
const LAT = 47.6062;
const LNG0 = -122.3321; // the speeding-corrected trace's start
const EAST = 90;
const mLng = (m: number): number => m / (M_PER_DEG * Math.cos((LAT * Math.PI) / 180));
const mLat = (m: number): number => m / M_PER_DEG;
const keyAt = (lat: number, lng: number): string => tileKey(tileFor(lat, lng));

/** The fixture corridor: one east-west road, 35 mph. */
const road = (over: Partial<LimitSegment> = {}): LimitSegment => ({
  id: 'corridor',
  provider: 'osm',
  limitMph: 35,
  highway: 'primary',
  oneway: 0,
  line: encodePolyline([
    { lat: LAT, lng: -122.333 },
    { lat: LAT, lng: -122.299 },
  ]),
  ...over,
});

const MOVING = { gnssValid: true, speedMps: 20 };
/** The sign-only sample (`client.ts` `signOnly`): printed, never scored. */
const signOnly = (limitMph: number) => ({ limitMps: mphToMps(limitMph), source: 'statutory', matchConfidence: SIGN_ONLY_CONFIDENCE, parallelRoads: false });
const STOPPED = { gnssValid: true, speedMps: 0.5 };

let clock: number;
let db: Db;
let selects: number;
let writes: number;
let client: SpeedLimitClient;
let errors: unknown[];
let online: boolean;

interface FakeOptions {
  segmentsFor?: (key: string) => LimitSegment[];
  truncated?: boolean;
  fallback?: 'aws' | null;
  point?: PointResponse;
  expiresIn?: number;
}

function fakeApi(opts: FakeOptions = {}) {
  const segmentsFor = opts.segmentsFor ?? (() => [road()]);
  const getTiles = jest.fn(
    async (keys: string[]): Promise<TileBatchResponse> => ({
      tiles: keys.map((tile) => ({
        tile,
        expiresAt: clock + (opts.expiresIn ?? DAY),
        truncated: opts.truncated ?? false,
        segments: segmentsFor(tile),
      })),
      fallback: opts.fallback ?? null,
    })
  );
  const lookupPoint = jest.fn(
    async (): Promise<PointResponse> =>
      opts.point ?? { limitMph: null, source: 'unknown', matchConfidence: 0, parallelRoads: false, provider: null }
  );
  return { api: { getTiles, lookupPoint } satisfies SpeedLimitApi, getTiles, lookupPoint };
}

/** The warm-up is off unless a test asks for it: it adds its own request (covered below). */
function make(api: SpeedLimitApi, extra: { persist?: boolean; warmAheadM?: readonly number[] } = {}): SpeedLimitClient {
  client = createSpeedLimitClient({
    warmAheadM: [],
    ...extra,
    db,
    api,
    now: () => clock,
    online: () => online,
    onError: (e) => errors.push(e),
  });
  return client;
}

beforeEach(async () => {
  clock = T0;
  errors = [];
  online = true;
  selects = 0;
  writes = 0;
  const raw = await createSqlJsDb();
  await migrate(raw);
  // Count every tile read (`getTile`'s SELECT) — the recovery test's measure (rev1: I7).
  db = {
    execute: (sql, params) => {
      if (/SELECT \* FROM speed_limit_tiles/.test(sql)) selects += 1;
      if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)/i.test(sql)) writes += 1;
      return raw.execute(sql, params);
    },
    transaction: (fn) => raw.transaction(fn),
  };
});

/** A tile stored as this build stores one (the current road layer's envelope). */
const store = (key: string, segments: unknown[], expiresAt = clock + DAY) =>
  createTilesRepo(db).putTile(key, expiresAt, { v: TILE_DATA_VERSION, truncated: false, segments });

describe('the network budget (§3.5, R7)', () => {
  it('startTrip sends one batch of the prefetch set: current, next along course, and lateral', async () => {
    const { api, getTiles } = fakeApi();
    make(api).startTrip(LAT, LNG0, EAST);
    client.prefetch(LAT, LNG0, EAST); // the engine's first-fix prefetch: those keys are in flight
    await client.settled();

    expect(getTiles).toHaveBeenCalledTimes(1);
    const keys = getTiles.mock.calls[0]![0];
    expect(keys).toEqual(prefetchSet(LAT, LNG0, EAST).map(tileKey));
    expect(keys).toEqual(['15/5249/11443', '15/5250/11443', '15/5249/11444', '15/5250/11444']);
    expect(client.stats().requestsThisTrip).toBe(1);
  });

  it('drives 2 km with one batch per km at most, lookups never touch the network, and the limit is known', async () => {
    const { api, getTiles } = fakeApi();
    make(api).startTrip(LAT, LNG0, EAST);
    const perCall: number[] = [];
    let known = 0;
    let rows = 0;
    for (let m = 0; m <= 2000; m += 25) {
      const lng = LNG0 + mLng(m);
      if (m % 1000 === 0) {
        const before = getTiles.mock.calls.length;
        client.prefetch(LAT, lng, EAST);
        await client.settled();
        perCall.push(getTiles.mock.calls.length - before);
      }
      const before = getTiles.mock.calls.length;
      const s = client.lookup(LAT, lng, EAST, MOVING);
      await client.settled();
      expect(getTiles.mock.calls.length).toBe(before);
      rows += 1;
      if (s?.limitMps != null) known += 1;
    }
    expect(perCall.every((n) => n <= 1)).toBe(true);
    expect(getTiles.mock.calls.length).toBeLessThanOrEqual(1 + perCall.length);
    const all = getTiles.mock.calls.flatMap((c) => c[0]);
    expect(new Set(all).size).toBe(all.length); // no tile fetched twice
    expect(known / rows).toBeGreaterThanOrEqual(0.9);
  });

  it('asks only for tiles neither in memory nor fresh in SQLite, and not at all when every one is', async () => {
    const set = prefetchSet(LAT, LNG0, EAST).map(tileKey);
    await store(set[0]!, [road()]);
    await store(set[1]!, [road()]);
    const { api, getTiles } = fakeApi();
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(1);
    expect(getTiles.mock.calls[0]![0]).toEqual(set.slice(2));

    client.prefetch(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(1);
  });

  it('refetches a tile that expired in SQLite, and one that expired in memory', async () => {
    const set = prefetchSet(LAT, LNG0, EAST).map(tileKey);
    for (const k of set) await store(k, [road()], clock - 1);
    const { api, getTiles } = fakeApi();
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles.mock.calls[0]![0]).toEqual(set);
    expect(client.lookup(LAT, LNG0, EAST, MOVING)?.limitMps).toBeCloseTo(mphToMps(35));

    clock += DAY + 1; // every tile the fake served has now expired
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toBeNull();
    client.prefetch(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(2);
    expect(getTiles.mock.calls[1]![0]).toEqual(set);
  });

  it('stores a fetched tile with its expiry capped at 30 days', async () => {
    const { api } = fakeApi({ expiresIn: 60 * DAY });
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    const { rows } = await db.execute('SELECT tile_key, expires_at FROM speed_limit_tiles');
    expect(rows).toHaveLength(4);
    for (const r of rows) expect(r.expires_at).toBe(T0 + MAX_TILE_TTL_MS);
  });

  it('makes zero requests offline, and still serves tiles from SQLite', async () => {
    online = false;
    await store(keyAt(LAT, LNG0), [road({ limitMph: null })]);
    const { api, getTiles, lookupPoint } = fakeApi({ fallback: 'aws' });
    make(api).startTrip(LAT, LNG0, EAST);
    client.prefetch(LAT, LNG0, EAST);
    for (let i = 0; i < 20; i += 1) {
      client.lookup(LAT, LNG0 + mLng(i * 5), EAST, MOVING);
      await client.settled();
    }
    expect(getTiles).not.toHaveBeenCalled();
    expect(lookupPoint).not.toHaveBeenCalled();
    expect(client.stats().requestsThisTrip).toBe(0);
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toMatchObject({ source: 'statutory', limitMps: mphToMps(45) });
  });

  it('a batch the contract rejects is reported, stores nothing, and the next prefetch asks again', async () => {
    const invoke = jest.fn(async () => ({ data: { tiles: [], fallback: null, extra: true }, error: null }));
    make(createSupabaseSpeedLimitApi({ functions: { invoke } })).startTrip(LAT, LNG0, EAST);
    await client.settled();
    expect(errors).toHaveLength(1);
    expect(await createTilesRepo(db).count()).toBe(0);
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toBeNull();

    client.prefetch(LAT, LNG0, EAST);
    await client.settled();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('a request that never answers is let go at the time-out by a pump alone (Android, RoadWise behind), and its tiles are asked for again', async () => {
    let t = 0;
    // Plain JS timers paused: only a pump (the drive's next row) fires the time-out.
    const timers = createPumpedTimers({ now: () => t, setTimeout: () => null, clearTimeout: () => {} });
    const invoke = jest.fn((_name: string, _options: Record<string, unknown>) => new Promise<{ data: unknown; error: unknown }>(() => {}));
    const flush = async () => {
      for (let i = 0; i < 20; i += 1) await new Promise<void>((r) => setImmediate(() => r()));
    };
    make(createSupabaseSpeedLimitApi({ functions: { invoke } }, timers)).startTrip(LAT, LNG0, EAST);
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
    // Held in flight: asking again sends nothing.
    client.prefetch(LAT, LNG0, EAST);
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);

    t = SPEED_LIMIT_REQUEST_TIMEOUT_MS;
    timers.pump();
    await flush();
    expect(errors).toHaveLength(1);
    client.prefetch(LAT, LNG0, EAST);
    await flush();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1]![0]).toBe(invoke.mock.calls[0]![0]);
  });

  it('ignores a tile in the reply that it did not ask for', async () => {
    const { api } = fakeApi();
    api.getTiles.mockImplementationOnce(async (keys: string[]) => ({
      tiles: [...keys, '15/1/1'].map((tile) => ({ tile, expiresAt: clock + DAY, truncated: false, segments: [] })),
      fallback: null,
    }));
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    await expect(createTilesRepo(db).getTile('15/1/1', clock)).resolves.toBeNull();
  });
});

describe('memory (rev1: I6, I7)', () => {
  it('uses a tile already in SQLite on a memory miss, without a network call', async () => {
    await store(keyAt(LAT, LNG0), [road()]);
    const { api, getTiles } = fakeApi();
    make(api);
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toBeNull(); // not in memory yet: null now
    await client.settled();
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toEqual({
      limitMps: mphToMps(35),
      source: 'posted',
      matchConfidence: 0.95,
      parallelRoads: false,
    });
    expect(getTiles).not.toHaveBeenCalled();
    expect(client.stats()).toMatchObject({ sqliteLoads: 1, memoryTiles: 1, requestsThisTrip: 0 });
  });

  it('looks a tile up in SQLite once when it is not there, not on every row', async () => {
    online = false;
    make(fakeApi().api);
    for (let i = 0; i < 100; i += 1) {
      expect(client.lookup(LAT, LNG0, EAST, MOVING)).toBeNull();
      await client.settled();
    }
    expect(selects).toBe(1);
  });

  it('holds at most 12 decoded tiles, evicting the least recently used', async () => {
    const t0 = tileFor(LAT, LNG0);
    const points = Array.from({ length: 13 }, (_, i) => {
      const b = tileBounds({ ...t0, x: t0.x + i });
      return { lat: LAT, lng: (b.minLng + b.maxLng) / 2 };
    });
    for (const p of points) await store(keyAt(p.lat, p.lng), [road()]);
    make(fakeApi().api);
    for (const p of points) await client.lookupStored(p.lat, p.lng, EAST);
    expect(client.stats().memoryTiles).toBe(12);
    expect(selects).toBe(13);
    await client.lookupStored(points[12]!.lat, points[12]!.lng, EAST); // still held
    expect(selects).toBe(13);
    await client.lookupStored(points[0]!.lat, points[0]!.lng, EAST); // evicted: read again
    expect(selects).toBe(14);
  });

  it('matches against every tile in memory near the point, not only the one it falls in', async () => {
    // The corridor is 4.1 m north of the edge between rows 11443 and 11444. Put the road only in
    // the northern tile and stand 3 m south of the edge, in a southern tile that holds nothing.
    const north = tileFor(LAT, LNG0);
    const edge = tileBounds(north).minLat;
    const p = { lat: edge - mLat(3), lng: LNG0 };
    expect(keyAt(p.lat, p.lng)).toBe(tileKey({ ...north, y: north.y + 1 }));
    await store(tileKey(north), [road()]);
    await store(keyAt(p.lat, p.lng), []);
    make(fakeApi().api);
    await client.lookupStored(LAT, LNG0, EAST);
    await client.lookupStored(p.lat, p.lng, EAST);
    expect(client.lookup(p.lat, p.lng, EAST, MOVING)?.limitMps).toBeCloseTo(mphToMps(35));
  });

  it('recovering a 3600-row trip across 3 tiles reads each tile from SQLite once', async () => {
    const end = -122.3009;
    for (const x of [5249, 5250, 5251]) await store(`15/${x}/11443`, [road()]);
    make(fakeApi().api);
    const rows = Array.from({ length: 3600 }, (_, i) => LNG0 + ((end - LNG0) * i) / 3599);
    expect(new Set(rows.map((lng) => keyAt(LAT, lng))).size).toBe(3);

    let known = 0;
    for (const lng of rows) {
      const s = await client.lookupStored(LAT, lng, EAST);
      if (s?.limitMps === mphToMps(35)) known += 1;
    }
    expect(selects).toBe(3);
    expect(client.stats().sqliteLoads).toBe(3);
    expect(known).toBe(3600);
  });

  it('concurrent recovery lookups share one read per tile', async () => {
    for (const x of [5249, 5250, 5251]) await store(`15/${x}/11443`, [road()]);
    make(fakeApi().api);
    const rows = Array.from({ length: 300 }, (_, i) => LNG0 + ((-122.3009 - LNG0) * i) / 299);
    const out = await Promise.all(rows.map((lng) => client.lookupStored(LAT, lng, EAST)));
    expect(selects).toBe(3);
    expect(out.every((s) => s?.source === 'posted')).toBe(true);
  });

  it('lookupStored is null for a tile that was never stored', async () => {
    make(fakeApi().api);
    await expect(client.lookupStored(LAT, LNG0, EAST)).resolves.toBeNull();
  });
});

describe('honesty (§13.2, rev1: I8)', () => {
  async function loaded(segments: LimitSegment[] = [road()]) {
    await store(keyAt(LAT, LNG0), segments);
    make(fakeApi().api);
    await client.lookupStored(LAT, LNG0, EAST);
  }

  it('an invalid fix is unknown even right after a match, and the match does not come back', async () => {
    await loaded();
    expect(client.lookup(LAT, LNG0, EAST, MOVING)?.limitMps).toBeCloseTo(mphToMps(35));
    // A tunnel: the row keeps the last fix's position, course -1, no speed.
    expect(client.lookup(LAT, LNG0, -1, { gnssValid: false, speedMps: null })).toBeNull();
    expect(client.lookup(LAT, LNG0, EAST, { gnssValid: false, speedMps: 20 })).toBeNull();
    // Out of the tunnel, stopped with no course 40 m off the road: the pre-tunnel match is not carried over.
    expect(client.lookup(LAT + mLat(40), LNG0, -1, STOPPED)).toBeNull();
  });

  it('stopped with no course, the previous match holds within 30 m and nowhere else', async () => {
    await loaded();
    const match = client.lookup(LAT, LNG0, EAST, MOVING);
    expect(match?.source).toBe('posted');
    expect(STICKY_RADIUS_M).toBe(30);
    expect(MIN_MOVING_MPS).toBe(2);
    expect(client.lookup(LAT, LNG0 + mLng(10), -1, STOPPED)).toEqual(match);
    expect(client.lookup(LAT + mLat(40), LNG0, -1, STOPPED)).toBeNull();
    // Moving (5 m/s) with no course: not the stopped hold; the one road here names 35 (sign-only).
    expect(client.lookup(LAT, LNG0, -1, { gnssValid: true, speedMps: 5 })).toEqual(signOnly(35));
  });

  it("standing with no course and nothing carried: the nearest road's own limit, matched along it; none within 25 m is null", async () => {
    await loaded();
    const posted = { limitMps: mphToMps(35), source: 'posted', matchConfidence: 0.95, parallelRoads: false };
    expect(client.lookup(LAT, LNG0, -1, STOPPED)).toEqual(posted);
    client.resetTrip();
    await client.lookupStored(LAT, LNG0, EAST);
    // An unknown speed with no course counts as standing.
    expect(client.lookup(LAT + mLat(8), LNG0, -1, { gnssValid: true, speedMps: null })).toEqual(posted);
    client.resetTrip();
    await client.lookupStored(LAT, LNG0, EAST);
    expect(client.lookup(LAT + mLat(40), LNG0, -1, STOPPED)).toBeNull();
    // A reverse one-way is read against its digitised direction, so it still passes.
    client.resetTrip();
    await store(keyAt(LAT, LNG0), [road({ oneway: -1 })]);
    await client.lookupStored(LAT, LNG0, EAST);
    expect(client.lookup(LAT, LNG0, -1, STOPPED)).toEqual(posted);
  });

  it('standing with no course on a tile not loaded yet: null, and the tile is read from SQLite for the next row', async () => {
    await store(keyAt(LAT, LNG0), [road()]);
    make(fakeApi().api);
    expect(client.lookup(LAT, LNG0, -1, STOPPED)).toBeNull();
    await client.settled();
    expect(client.lookup(LAT, LNG0, -1, STOPPED)?.limitMps).toBeCloseTo(mphToMps(35));
  });

  it("an untagged road is its class default (primary: 45), statutory, at the road match's confidence", async () => {
    await loaded([road({ limitMph: null })]);
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toEqual({
      limitMps: mphToMps(45),
      source: 'statutory',
      matchConfidence: 0.95,
      parallelRoads: false,
    });
  });

  it('an untagged road of a class with no default is unknown — no number, confidence 0', async () => {
    await loaded([road({ limitMph: null, highway: 'service' })]);
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toEqual({
      limitMps: null,
      source: 'unknown',
      matchConfidence: 0,
      parallelRoads: false,
    });
  });

  it("returns the matcher's confidence unaltered (the HUD shows a limit only at ≥ 0.8)", async () => {
    const parallel = road({
      id: 'frontage',
      limitMph: 25,
      highway: 'service',
      line: encodePolyline([
        { lat: LAT + mLat(8), lng: -122.333 },
        { lat: LAT + mLat(8), lng: -122.299 },
      ]),
    });
    await loaded([road(), parallel]);
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toEqual({
      limitMps: mphToMps(35),
      source: 'posted',
      matchConfidence: 0.6,
      parallelRoads: true,
    });
  });

  it('a lookup with no tile in memory is null — never a guess', async () => {
    make(fakeApi().api);
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toBeNull();
  });
});

describe('point lookups (R7: only with fallback aws, charged to the per-km budget)', () => {
  const answer: PointResponse = {
    limitMph: 40,
    source: 'cached',
    matchConfidence: 0.7,
    parallelRoads: false,
    provider: 'aws',
  };
  const untagged = () => [road({ limitMph: null })];

  async function drive(from: number, rows: number, opts = MOVING): Promise<(ReturnType<SpeedLimitClient['lookup']>)[]> {
    const out = [];
    for (let i = 0; i < rows; i += 1) {
      out.push(client.lookup(LAT, LNG0 + mLng(from + i * 20), EAST, opts));
      await client.settled();
    }
    return out;
  }

  it('never happens when the server has said there is no fallback', async () => {
    const { api, lookupPoint } = fakeApi({ segmentsFor: untagged, fallback: null, point: answer });
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    await drive(0, 20);
    expect(lookupPoint).not.toHaveBeenCalled();
  });

  it('with fallback aws: after 5 unknown moving rows, once per km, and its answer is used', async () => {
    const { api, lookupPoint } = fakeApi({ segmentsFor: untagged, fallback: 'aws', point: answer });
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    expect(UNKNOWN_ROWS_BEFORE_POINT_LOOKUP).toBe(5);

    await drive(0, 4);
    expect(lookupPoint).not.toHaveBeenCalled();
    await drive(80, 1); // the fifth
    expect(lookupPoint).toHaveBeenCalledTimes(1);
    expect(lookupPoint.mock.calls[0]).toEqual([{ lat: LAT, lng: LNG0 + mLng(80), heading: EAST, radiusM: 25 }]);

    // The answer covers the road ahead of where it was asked, in this direction.
    const [ahead] = await drive(180, 1);
    expect(ahead).toEqual({ limitMps: mphToMps(40), source: 'cached', matchConfidence: 0.7, parallelRoads: false });
    expect(client.lookup(LAT, LNG0 + mLng(180), 270, MOVING)?.source).toBe('statutory'); // the other way

    // Past it, unknown again — but this km's lookup is spent.
    await drive(400, 10);
    expect(lookupPoint).toHaveBeenCalledTimes(1);
    // The next km's prefetch makes one more available.
    client.prefetch(LAT, LNG0 + mLng(600), EAST);
    await client.settled();
    await drive(620, 1);
    expect(lookupPoint).toHaveBeenCalledTimes(2);
    // requestsThisTrip counts every network request: the batches and the point lookups.
    expect(client.stats()).toMatchObject({
      pointLookupsThisTrip: 2,
      requestsThisTrip: api.getTiles.mock.calls.length + 2,
    });
  });

  it('not while slow, and an unknown answer caches nothing', async () => {
    const { api, lookupPoint } = fakeApi({ segmentsFor: untagged, fallback: 'aws' });
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    await drive(0, 10, { gnssValid: true, speedMps: 1 });
    expect(lookupPoint).not.toHaveBeenCalled();
    await drive(0, 6);
    expect(lookupPoint).toHaveBeenCalledTimes(1);
    const [next] = await drive(120, 1);
    expect(next?.source).toBe('statutory');
  });

  it('a failed point lookup is reported and the drive carries on', async () => {
    const { api, lookupPoint } = fakeApi({ segmentsFor: untagged, fallback: 'aws' });
    lookupPoint.mockRejectedValueOnce(new Error('offline'));
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    await drive(0, 6);
    expect(errors).toHaveLength(1);
    expect(client.lookup(LAT, LNG0, EAST, MOVING)?.source).toBe('statutory');
  });

  it('a point answer (posted or cached) beats the class default where it covers the road', async () => {
    const { api, lookupPoint } = fakeApi({ segmentsFor: untagged, fallback: 'aws', point: answer });
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    const [before] = await drive(0, 1);
    expect(before).toMatchObject({ source: 'statutory', limitMps: mphToMps(45) });
    await drive(20, 5);
    expect(lookupPoint).toHaveBeenCalledTimes(1);
    const [after] = await drive(140, 1);
    expect(after).toEqual({ limitMps: mphToMps(40), source: 'cached', matchConfidence: 0.7, parallelRoads: false });
  });
});

describe('a tile the server is still filling (the OpenStreetMap load behind a first drive through an area)', () => {
  const batchOf = (keys: string[], filling: boolean, segments: LimitSegment[]): TileBatchResponse => ({
    tiles: keys.map((tile) => ({ tile, expiresAt: clock + DAY, truncated: false, filling, segments })),
    fallback: null,
  });

  it('is kept 5 s, doubling to 25 s per re-ask, then the first lookup on it asks for that tile alone and the filled reply replaces it', async () => {
    expect([0, 1, 2, 3, 7].map(fillingRetryMs)).toEqual([5_000, 10_000, 20_000, 25_000, FILLING_RETRY_MS]);
    expect(FILLING_RETRY_MS).toBe(25_000);
    const { api, getTiles } = fakeApi();
    getTiles.mockImplementationOnce(async (keys) => batchOf(keys, true, []));
    getTiles.mockImplementationOnce(async (keys) => batchOf(keys, false, [road()]));
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(1);
    // Loaded, empty: unknown, not null (the tile is in memory), and no request from the lookup.
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toMatchObject({ source: 'unknown' });
    const own = keyAt(LAT, LNG0);
    const row = await createTilesRepo(db).getTile<unknown>(own, clock);
    expect(row?.expires_at).toBe(clock + 5_000);
    clock += 5_000 - 1;
    client.lookup(LAT, LNG0, EAST, MOVING);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(1);

    clock += 1;
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toBeNull(); // expired: nothing in memory for this row
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(2);
    // The re-ask bypasses the HTTP cache: the cached copy is the "filling" reply it replaces.
    expect(getTiles.mock.calls[1]).toEqual([[own], { fresh: true }]);
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toMatchObject({ source: 'posted', limitMps: mphToMps(35) });
    expect((await createTilesRepo(db).getTile<unknown>(own, clock))?.expires_at).toBe(clock + DAY);
    // Filled: no further retry, however long the drive goes on.
    clock += 10 * FILLING_RETRY_MS;
    client.lookup(LAT, LNG0, EAST, MOVING);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(2);
    expect(client.stats().requestsThisTrip).toBe(2);
  });

  it('asks again at most FILLING_RETRIES_MAX times per tile per trip, never offline, and the prefetch still refreshes it', async () => {
    expect(FILLING_RETRIES_MAX).toBe(8);
    const { api, getTiles } = fakeApi();
    getTiles.mockImplementation(async (keys) => batchOf(keys, true, []));
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    for (let i = 0; i < FILLING_RETRIES_MAX + 3; i += 1) {
      clock += FILLING_RETRY_MS;
      client.lookup(LAT, LNG0, EAST, MOVING);
      await client.settled();
      client.lookup(LAT, LNG0, EAST, MOVING); // a second lookup on the same expired tile asks nothing more
      await client.settled();
    }
    expect(getTiles).toHaveBeenCalledTimes(1 + FILLING_RETRIES_MAX);
    // The kilometre prefetch re-requests every expired tile as usual.
    client.prefetch(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(2 + FILLING_RETRIES_MAX);

    online = false;
    clock += FILLING_RETRY_MS;
    client.resetTrip();
    client.startTrip(LAT, LNG0, EAST);
    await client.settled();
    client.lookup(LAT, LNG0, EAST, MOVING);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(2 + FILLING_RETRIES_MAX);
  });
});

describe('HTTP caching of tile requests', () => {
  it('an ordinary batch may be cached (no options); one with a tile that came back filling is always fresh, filled or not', async () => {
    const { api, getTiles } = fakeApi();
    getTiles.mockImplementationOnce(async (keys) => ({
      tiles: keys.map((tile) => ({ tile, expiresAt: clock + DAY, truncated: false, filling: true, segments: [] })),
      fallback: null,
    }));
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles.mock.calls[0]).toHaveLength(1);
    const asked = getTiles.mock.calls[0]![0];
    // The kilometre prefetch over the same (now expired) filling tiles is fresh too.
    clock += 5_000;
    client.prefetch(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(2);
    expect(getTiles.mock.calls[1]).toEqual([asked, { fresh: true }]);
    // Filled now: a later trip's batch over tiles that never came back filling is an ordinary one.
    client.resetTrip();
    clock += 2 * DAY;
    client.startTrip(LAT + mLat(5000), LNG0, EAST);
    await client.settled();
    expect(getTiles.mock.calls.at(-1)).toHaveLength(1);
  });
});

describe('moving with no GPS course (iOS reports none on a poor sky view)', () => {
  const NO_COURSE = { gnssValid: true, speedMps: 8 };
  async function loaded(segments: LimitSegment[], truncated = false) {
    await createTilesRepo(db).putTile(keyAt(LAT, LNG0), clock + DAY, { v: TILE_DATA_VERSION, truncated, segments });
    make(fakeApi().api);
    await client.lookupStored(LAT, LNG0, EAST);
  }
  /** A road parallel to the corridor, `northM` metres north of it. */
  const beside = (northM: number, over: Partial<LimitSegment> = {}): LimitSegment =>
    road({
      id: `beside${northM}`,
      line: encodePolyline([
        { lat: LAT + mLat(northM), lng: -122.333 },
        { lat: LAT + mLat(northM), lng: -122.299 },
      ]),
      ...over,
    });

  it('one road within 25 m: its limit, sign-only (shown, never scored), and the stopped hold keeps it', async () => {
    await loaded([road()]);
    const out = client.lookup(LAT, LNG0, -1, NO_COURSE);
    expect(out).toEqual(signOnly(35));
    expect(limitShown(out!)).toBe(true);
    expect(limitActionable(out!)).toBe(false);
    // Slowing to a stop with no course: the last limit shown holds within 30 m.
    expect(client.lookup(LAT, LNG0 + mLng(10), -1, STOPPED)).toEqual(signOnly(35));
  });

  it('every road nearby naming the same limit (a divided road, its two carriageways) agrees', async () => {
    await loaded([road(), beside(15)]);
    expect(client.lookup(LAT, LNG0, -1, NO_COURSE)).toEqual(signOnly(35));
  });

  it('roads naming different limits, or one naming none: null, never one of them picked', async () => {
    await loaded([road(), beside(15, { limitMph: 25, highway: 'residential' })]);
    expect(client.lookup(LAT, LNG0, -1, NO_COURSE)).toBeNull();
    client.resetTrip();
    await loaded([road(), beside(15, { limitMph: null, highway: 'service' })]);
    expect(client.lookup(LAT, LNG0, -1, NO_COURSE)).toBeNull();
    // An untagged primary's default (45) is not the corridor's 35.
    client.resetTrip();
    await loaded([road(), beside(15, { limitMph: null })]);
    expect(client.lookup(LAT, LNG0, -1, NO_COURSE)).toBeNull();
  });

  it("an untagged road alone names its class default; a road past 25 m doesn't count", async () => {
    await loaded([road({ limitMph: null })]);
    expect(client.lookup(LAT, LNG0, -1, NO_COURSE)).toEqual(signOnly(45));
    client.resetTrip();
    await loaded([road(), beside(30, { limitMph: 25 })]);
    expect(client.lookup(LAT, LNG0, -1, NO_COURSE)).toEqual(signOnly(35));
    expect(client.lookup(LAT + mLat(60), LNG0, -1, NO_COURSE)).toBeNull();
  });

  it('a fill-in naming another number disagrees; one naming none says nothing', async () => {
    await loaded([road(), beside(5, { provider: 'hpms', id: 'h1', limitMph: 40 })]);
    expect(client.lookup(LAT, LNG0, -1, NO_COURSE)).toBeNull();
    client.resetTrip();
    await loaded([road(), beside(5, { provider: 'hpms', id: 'h1', limitMph: null })]);
    expect(client.lookup(LAT, LNG0, -1, NO_COURSE)).toEqual(signOnly(35));
  });

  it('a truncated tile nearby (the car’s road may be the one dropped): null', async () => {
    await loaded([road()], true);
    expect(client.lookup(LAT, LNG0, -1, NO_COURSE)).toBeNull();
  });

  it('the own tile not in memory: null, and it is read from SQLite (or asked for) for the next row', async () => {
    await store(keyAt(LAT, LNG0), [road()]);
    make(fakeApi().api);
    expect(client.lookup(LAT, LNG0, -1, NO_COURSE)).toBeNull();
    await client.settled();
    expect(client.lookup(LAT, LNG0, -1, NO_COURSE)).toEqual(signOnly(35));
    const { api, getTiles } = fakeApi();
    make(api);
    expect(client.lookup(LAT + mLat(5000), LNG0, -1, NO_COURSE)).toBeNull();
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(1);
  });

  it('never a point lookup without a course', async () => {
    const { api, lookupPoint } = fakeApi({ fallback: 'aws', segmentsFor: () => [] });
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    for (let i = 0; i < 2 * UNKNOWN_ROWS_BEFORE_POINT_LOOKUP; i += 1) expect(client.lookup(LAT, LNG0, -1, NO_COURSE)).toBeNull();
    await client.settled();
    expect(lookupPoint).not.toHaveBeenCalled();
  });
});

describe('the warm-up: the fill cells ahead start loading before the car gets there', () => {
  const warmOn = { warmAheadM: WARM_AHEAD_M };

  it('asks for the tile 3 km ahead in its own request when it lies in the next fill cell (6 km ahead is the same cell: one tile)', async () => {
    expect(WARM_AHEAD_M).toEqual([3000, 6000]);
    const { api, getTiles } = fakeApi();
    make(api, warmOn).startTrip(LAT, LNG0, EAST);
    await client.settled();
    const ahead = LNG0 + mLng(3000);
    expect(fillCellKey(LAT, ahead)).not.toBe(fillCellKey(LAT, LNG0));
    expect(fillCellKey(LAT, LNG0 + mLng(6000))).toBe(fillCellKey(LAT, ahead));
    expect(getTiles).toHaveBeenCalledTimes(2);
    const calls = getTiles.mock.calls.map((c) => c[0]);
    expect(calls).toContainEqual(prefetchSet(LAT, LNG0, EAST).map(tileKey));
    expect(calls).toContainEqual([keyAt(LAT, ahead)]);
    // Fetched like any tile: in memory once the car is there (null would mean not loaded).
    expect(client.lookup(LAT, ahead, EAST, MOVING)).not.toBeNull();
  });

  it("nothing to warm while the ground ahead stays in the car's own cell, without a course, or offline", async () => {
    const lat = 47.62; // cell 47.6–47.7: 6 km north is still inside it
    const { api, getTiles } = fakeApi();
    make(api, warmOn).startTrip(lat, LNG0, 0);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(1);
    client.resetTrip();
    client.prefetch(LAT, LNG0, -1);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(2); // mid-trip with no course: the 2 × 2 block only
    client.resetTrip();
    online = false;
    client.startTrip(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(2);
  });

  it('a trip that starts with no course warms the fill cells around it, and its first course asks for the tiles ahead once', async () => {
    expect(WARM_AROUND_M).toBe(3000);
    const { api, getTiles } = fakeApi();
    make(api, warmOn).startTrip(LAT, LNG0, -1);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(2);
    const block = prefetchSet(LAT, LNG0, -1).map(tileKey);
    const calls = getTiles.mock.calls.map((c) => c[0]);
    expect(calls).toContainEqual(block);
    const around = calls.find((c) => c !== calls.find((k) => k.join() === block.join())) ?? [];
    // 47.6062, -122.3321 sits 0.7 km above its cell's south edge and 2.5 km short of its east one:
    // the cells south and east start loading, one tile each.
    const cellOf = (k: string): string => {
      const b = tileBounds(parseTileKey(k)!);
      return fillCellKey((b.minLat + b.maxLat) / 2, (b.minLng + b.maxLng) / 2);
    };
    expect(around).toHaveLength(2);
    expect(around.map(cellOf).sort()).toEqual([fillCellKey(LAT - mLat(3000), LNG0), fillCellKey(LAT, LNG0 + mLng(3000))].sort());
    for (const k of around) expect(block).not.toContain(k);

    const ahead = prefetchSet(LAT, LNG0, EAST).map(tileKey).filter((k) => !block.includes(k));
    expect(ahead.length).toBeGreaterThan(0);
    client.lookup(LAT, LNG0, EAST, MOVING);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(3);
    expect(getTiles.mock.calls[2]?.[0]).toEqual(ahead);
    client.lookup(LAT, LNG0 + mLng(20), EAST, MOVING);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(3);
  });

  it('far north, a course-less start that reaches more fill cells than one request may carry splits them into requests the server accepts', async () => {
    // 68.095 N, 20.05 E: 0.1 deg of longitude is ~4.2 km, so the eight points 3 km away land in five
    // other cells (N, NE, NW, E, W).
    const lat = 68.095;
    const lng = 20.05;
    const { api, getTiles } = fakeApi();
    const fake = getTiles.getMockImplementation()!;
    // The real client refuses a batch the server would (`api.getTiles` parses with `TileKeysSchema`).
    getTiles.mockImplementation(async (keys) => fake(TileKeysSchema.parse(keys)));
    make(api, warmOn).startTrip(lat, lng, -1);
    await client.settled();
    expect(errors).toEqual([]);
    const block = prefetchSet(lat, lng, -1).map(tileKey);
    const calls = getTiles.mock.calls.map((c) => c[0]);
    for (const c of calls) expect(c.length).toBeLessThanOrEqual(MAX_TILES_PER_REQUEST);
    const warmedKeys = calls.filter((c) => c.join() !== block.join()).flat();
    expect(new Set(warmedKeys).size).toBe(warmedKeys.length);
    expect(warmedKeys).toHaveLength(5);
    expect(getTiles).toHaveBeenCalledTimes(3); // the 2 x 2 block, then 4 + 1 warmed tiles
  });

  it('a cell is warmed again no sooner than WARM_REPEAT_MS, and only while its tile is not fresh here', async () => {
    expect(WARM_REPEAT_MS).toBe(60_000);
    const { api, getTiles } = fakeApi();
    // The server is still loading everything: each tile comes back filling (kept 25 s).
    getTiles.mockImplementation(async (keys) => ({
      tiles: keys.map((tile) => ({ tile, expiresAt: clock + DAY, truncated: false, filling: true, segments: [] })),
      fallback: null,
    }));
    make(api, warmOn).startTrip(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(2);
    const warmTile = keyAt(LAT, LNG0 + mLng(3000));
    clock += 30_000;
    client.prefetch(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(3); // the expired prefetch set, no warm-up yet
    expect(getTiles.mock.calls[2]![0]).not.toContain(warmTile);
    clock += 31_000;
    client.prefetch(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(5);
    expect(getTiles.mock.calls.slice(3).map((c) => c[0])).toContainEqual([warmTile]);
  });
});

describe('lifecycle', () => {
  it('purgeExpired delegates to the tiles repository', async () => {
    await store('15/1/1', [], clock - 1);
    await store('15/1/2', [], clock + DAY);
    make(fakeApi().api);
    await expect(client.purgeExpired()).resolves.toBe(1);
    expect(await createTilesRepo(db).count()).toBe(1);
  });

  it("resetTrip clears the trip's counters and memory; a reply arriving after it is stored, not held", async () => {
    const { api } = fakeApi();
    const real = api.getTiles.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = () => r()));
    api.getTiles.mockImplementationOnce(async (keys: string[]) => {
      await gate;
      return real(keys);
    });
    make(api).startTrip(LAT, LNG0, EAST);
    while (api.getTiles.mock.calls.length === 0) await new Promise<void>((r) => setImmediate(() => r()));
    expect(client.stats().requestsThisTrip).toBe(1);

    client.resetTrip();
    release();
    await client.settled();
    expect(await createTilesRepo(db).count()).toBe(4);
    expect(client.stats()).toEqual({
      memoryTiles: 0,
      requestsThisTrip: 0,
      pointLookupsThisTrip: 0,
      sqliteLoads: 0,
      truncatedTiles: 0,
    });
    expect(client.lookup(LAT, LNG0, EAST, MOVING)).toBeNull();
  });

  it('a batch whose trip was reset before it was sent is never sent', async () => {
    const { api, getTiles } = fakeApi();
    make(api).startTrip(LAT, LNG0, EAST); // still checking SQLite
    client.resetTrip();
    await client.settled();
    expect(getTiles).not.toHaveBeenCalled();
  });
});

describe('fix round 1', () => {
  /** A tagged 25 mph frontage road 8 m north of the corridor — the car's own road is the corridor. */
  const frontage = () =>
    road({
      id: 'frontage',
      limitMph: 25,
      highway: 'service',
      line: encodePolyline([
        { lat: LAT + mLat(8), lng: -122.333 },
        { lat: LAT + mLat(8), lng: -122.299 },
      ]),
    });

  it('C-R1: a simulated drive (persist: false) writes nothing to SQLite, and still reads it', async () => {
    await store(keyAt(LAT, LNG0), [road()]);
    await store('15/1/1', [], clock - 1);
    writes = 0;
    const { api, getTiles } = fakeApi();
    make(api, { persist: false }).startTrip(LAT, LNG0, EAST);
    await client.settled();
    for (let m = 0; m <= 2000; m += 25) {
      if (m % 1000 === 0) client.prefetch(LAT, LNG0 + mLng(m), EAST);
      client.lookup(LAT, LNG0 + mLng(m), EAST, MOVING);
      await client.settled();
    }
    expect(getTiles).toHaveBeenCalled(); // tiles were fetched and used in memory…
    expect(client.lookup(LAT, LNG0 + mLng(2000), EAST, MOVING)?.limitMps).toBeCloseTo(mphToMps(35));
    await expect(client.purgeExpired()).resolves.toBe(0);
    expect(writes).toBe(0); // …but nothing was stored or deleted
    expect(await createTilesRepo(db).count()).toBe(2);
    expect(client.stats().sqliteLoads).toBeGreaterThan(0); // the stored tile was read
  });

  it('C-R4: a truncated tile keeps its flag in the stored payload and lives about a day', async () => {
    const { api } = fakeApi({ truncated: true, expiresIn: 20 * DAY });
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    const { rows } = await db.execute('SELECT expires_at, segments_json FROM speed_limit_tiles');
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.expires_at).toBe(T0 + TRUNCATED_TILE_TTL_MS);
      expect(JSON.parse(r.segments_json as string)).toEqual({ v: TILE_DATA_VERSION, truncated: true, segments: [road()] });
    }
    expect(TRUNCATED_TILE_TTL_MS).toBe(24 * 3600 * 1000);
    expect(client.stats().truncatedTiles).toBe(4);
  });

  it('C-R4: a truncated tile is not refetched each kilometre, nor on the next trip that day', async () => {
    const { api, getTiles } = fakeApi({ truncated: true });
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    client.prefetch(LAT, LNG0, EAST);
    await client.settled();
    client.resetTrip();
    clock += 12 * 3600 * 1000;
    client.startTrip(LAT, LNG0, EAST);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(1);
    expect(client.stats().truncatedTiles).toBe(4); // reloaded from SQLite with the flag
  });

  it('a tile stored from an older road layer (a plain array, or an envelope without the version) is not used: it is fetched again', async () => {
    // The server's road layer changed what a tile holds (TILE_DATA_VERSION 2: more road classes,
    // directional and zone limits; 3: a number with no unit is mph on a US road), so a tile kept
    // from before must not stand for its 30 days.
    for (const old of [[road({ limitMph: 25 })], { truncated: false, segments: [road({ limitMph: 25 })] }]) {
      await createTilesRepo(db).putTile(keyAt(LAT, LNG0), clock + DAY, old);
      const { api, getTiles } = fakeApi();
      make(api);
      expect(await client.lookupStored(LAT, LNG0, EAST)).toBeNull();
      client.lookup(LAT, LNG0, EAST, MOVING);
      await client.settled();
      expect(getTiles).toHaveBeenCalledTimes(1);
      expect(client.lookup(LAT, LNG0, EAST, MOVING)?.limitMps).toBeCloseTo(mphToMps(35));
      expect(client.stats().truncatedTiles).toBe(0);
    }
    expect(TILE_DATA_VERSION).toBe(3);
  });

  it("I1: a truncated tile that dropped the car's road but kept a parallel one never answers confidently", async () => {
    // Untruncated, the same tile would name the frontage road's 25 mph at 0.95 — the wrong limit,
    // confidently. That is exactly what truncation can produce, so the flag must hold it down.
    const own = keyAt(LAT, LNG0);
    await createTilesRepo(db).putTile(own, clock + DAY, { v: TILE_DATA_VERSION, truncated: false, segments: [frontage()] });
    make(fakeApi().api);
    expect((await client.lookupStored(LAT, LNG0, EAST))?.matchConfidence).toBe(0.95);

    await createTilesRepo(db).putTile(own, clock + DAY, { v: TILE_DATA_VERSION, truncated: true, segments: [frontage()] });
    make(fakeApi().api);
    await client.lookupStored(LAT, LNG0, EAST);
    const s = client.lookup(LAT, LNG0, EAST, MOVING);
    expect(s?.limitMps).toBeCloseTo(mphToMps(25));
    expect(s!.matchConfidence).toBeLessThanOrEqual(TRUNCATED_CONFIDENCE_CAP);
    expect(TRUNCATED_CONFIDENCE_CAP).toBe(0.6);
  });

  it('I1: a truncated tile holds the confidence down however the tile came, and rows near it count toward a point lookup', async () => {
    const { api, lookupPoint } = fakeApi({ truncated: true, fallback: 'aws', segmentsFor: () => [frontage()] });
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    for (let i = 0; i < 5; i += 1) {
      const s = client.lookup(LAT, LNG0 + mLng(i * 20), EAST, MOVING);
      expect(s!.matchConfidence).toBeLessThanOrEqual(0.6);
      await client.settled();
    }
    expect(lookupPoint).toHaveBeenCalledTimes(1);
  });

  it("NF-I1: a capped match uses the point answer it asked for, with the answer's own confidence", async () => {
    // The own-road-dropped case: the truncated tile keeps only the 25 mph frontage road. The
    // server's candidate query is not truncated and finds the corridor's 35 mph.
    const answer: PointResponse = {
      limitMph: 35,
      source: 'posted',
      matchConfidence: 0.95,
      parallelRoads: true,
      provider: 'osm',
    };
    const { api, lookupPoint } = fakeApi({
      truncated: true,
      fallback: 'aws',
      segmentsFor: () => [frontage()],
      point: answer,
    });
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    for (let i = 0; i < 5; i += 1) {
      expect(client.lookup(LAT, LNG0 + mLng(i * 20), EAST, MOVING)!.matchConfidence).toBeLessThanOrEqual(0.6);
      await client.settled();
    }
    expect(lookupPoint).toHaveBeenCalledTimes(1);
    const next = client.lookup(LAT, LNG0 + mLng(120), EAST, MOVING);
    expect(next).toEqual({ limitMps: mphToMps(35), source: 'posted', matchConfidence: 0.95, parallelRoads: true });
    // Used, so the trigger rests: many more rows on the answer's stretch ask nothing more.
    client.prefetch(LAT, LNG0 + mLng(120), EAST);
    await client.settled();
    for (let i = 0; i < 6; i += 1) {
      client.lookup(LAT, LNG0 + mLng(100 + i * 10), EAST, MOVING);
      await client.settled();
    }
    expect(lookupPoint).toHaveBeenCalledTimes(1);
  });

  it('NF-I1: capped rows make no request when no point answer could come (no fallback)', async () => {
    const { api, lookupPoint } = fakeApi({ truncated: true, fallback: null, segmentsFor: () => [frontage()] });
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    for (let i = 0; i < 20; i += 1) {
      expect(client.lookup(LAT, LNG0 + mLng(i * 20), EAST, MOVING)!.matchConfidence).toBeLessThanOrEqual(0.6);
      await client.settled();
    }
    expect(lookupPoint).not.toHaveBeenCalled();
    expect(client.stats().requestsThisTrip).toBe(1); // the trip-start batch only
  });

  it('M2: offline, a prefetch preloads the tiles ahead from SQLite, so a tile edge costs no null row', async () => {
    online = false;
    const set = prefetchSet(LAT, LNG0, EAST).map(tileKey);
    for (const k of set) await store(k, [road()]);
    const { api, getTiles } = fakeApi();
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    expect(client.stats().memoryTiles).toBe(4);
    // The next tile east, entered for the first time: answered at once, not null.
    const next = tileBounds(tileFor(LAT, LNG0));
    const lng = next.maxLng + mLng(5);
    expect(keyAt(LAT, lng)).toBe(set[1]);
    expect(client.lookup(LAT, lng, EAST, MOVING)?.limitMps).toBeCloseTo(mphToMps(35));
    expect(getTiles).not.toHaveBeenCalled();
  });
});

describe("the car's own tile is fetched as soon as it is missing, not a kilometre later", () => {
  const NORTH = 0;
  /** A 25 mph street north from the corridor, 200 m east of the start. */
  const X = LNG0 + mLng(200);
  const street = (): LimitSegment =>
    road({ id: 'north', limitMph: 25, highway: 'residential', line: encodePolyline([{ lat: LAT, lng: X }, { lat: LAT + mLat(3000), lng: X }]) });

  it('a turn into a tile the last prefetch did not cover: asked for at once, the limit there all along', async () => {
    const { api, getTiles } = fakeApi({ segmentsFor: () => [road(), street()] });
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    const covered = new Set(prefetchSet(LAT, LNG0, EAST).map(tileKey));
    // Up the street, one reading every 20 m: every row has the limit, and the first row in a tile
    // the batch left out asks for it then (the car's own tile first), not at the next kilometre.
    let asked: string | null = null;
    for (let lat = LAT; lat < LAT + mLat(1500); lat += mLat(20)) {
      const before = getTiles.mock.calls.length;
      expect(client.lookup(lat, X, NORTH, MOVING)?.limitMps).toBeCloseTo(mphToMps(25));
      await client.settled();
      if (asked === null && !covered.has(keyAt(lat, X))) {
        expect(getTiles.mock.calls.length).toBe(before + 1);
        asked = getTiles.mock.calls[before]![0][0]!;
        expect(asked).toBe(keyAt(lat, X));
        expect(lat - LAT).toBeLessThan(mLat(1000)); // before the engine's next 1 km prefetch
      }
    }
    expect(asked).not.toBeNull();
  });

  it('a missing tile whose request fails is asked for again after 10 s, doubling to 2 min; never offline', async () => {
    expect([1, 2, 3, 4, 5, 9].map(missingRetryMs)).toEqual([10_000, 20_000, 40_000, 80_000, 120_000, MISSING_RETRY_MAX_MS]);
    const { api, getTiles } = fakeApi();
    getTiles.mockRejectedValue(new Error('offline gateway'));
    make(api);
    const asks: number[] = [];
    for (let t = 0; t <= 75; t += 1) {
      const before = getTiles.mock.calls.length;
      expect(client.lookup(LAT, LNG0, EAST, MOVING)).toBeNull();
      await client.settled();
      if (getTiles.mock.calls.length > before) asks.push(t);
      clock += 1000;
    }
    expect(asks).toEqual([0, 10, 30, 70]);
    expect(errors.length).toBe(4);
    online = false;
    clock += 10 * MISSING_RETRY_MAX_MS;
    client.lookup(LAT, LNG0, EAST, MOVING);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(4);
  });

  it('a filling tile whose retries are spent is asked for every 2 minutes from then on', async () => {
    const { api, getTiles } = fakeApi();
    getTiles.mockImplementation(async (keys) => ({
      tiles: keys.map((tile) => ({ tile, expiresAt: clock + DAY, truncated: false, filling: true, segments: [] })),
      fallback: null,
    }));
    make(api).startTrip(LAT, LNG0, EAST);
    await client.settled();
    for (let i = 0; i < FILLING_RETRIES_MAX + 1; i += 1) {
      clock += FILLING_RETRY_MS;
      client.lookup(LAT, LNG0, EAST, MOVING);
      await client.settled();
    }
    expect(getTiles).toHaveBeenCalledTimes(1 + FILLING_RETRIES_MAX);
    clock += MISSING_RETRY_MAX_MS - 1;
    client.lookup(LAT, LNG0, EAST, MOVING);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(1 + FILLING_RETRIES_MAX);
    clock += 1;
    client.lookup(LAT, LNG0, EAST, MOVING);
    await client.settled();
    expect(getTiles).toHaveBeenCalledTimes(2 + FILLING_RETRIES_MAX);
  });
});

describe('the sign through a crawl and through an ambiguous stretch', () => {
  it('crawling with a course the match cannot use keeps the last limit shown within 30 m, and no further', async () => {
    await store(keyAt(LAT, LNG0), [road()]);
    make(fakeApi().api);
    await client.lookupStored(LAT, LNG0, EAST);
    const posted = client.lookup(LAT, LNG0, EAST, MOVING);
    expect(posted).toMatchObject({ source: 'posted', matchConfidence: 0.95 });
    const crawl = { gnssValid: true, speedMps: 1 };
    // At 2 mph the course wanders: 90° off the road fails the heading test.
    expect(client.lookup(LAT, LNG0 + mLng(10), 0, crawl)).toEqual(posted);
    expect(client.lookup(LAT, LNG0 + mLng(40), 0, crawl)).toMatchObject({ source: 'unknown' });
    // Moving at speed, a match the sign can't show is not covered up.
    expect(client.lookup(LAT, LNG0 + mLng(5), 0, MOVING)).toMatchObject({ source: 'unknown' });
  });

  /** A tagged 25 mph road leaving the corridor: 8 m north of it 300 m east of the start, 30 m north at 700 m. */
  const beside = () =>
    road({ id: 'beside', limitMph: 25, highway: 'residential', line: encodePolyline([{ lat: LAT + mLat(8), lng: LNG0 + mLng(300) }, { lat: LAT + mLat(30), lng: LNG0 + mLng(700) }]) });
  const besideAt = (m: number) => LAT + mLat(8 + (22 * (m - 300)) / 400);

  it('the road matched alone is stayed on, sign-only, where another runs within 10 m, until the car is clearly on another', async () => {
    await store(keyAt(LAT, LNG0), [road(), beside()]);
    make(fakeApi().api);
    await client.lookupStored(LAT, LNG0, EAST);
    // No road matched alone yet: the stretch beside the 25 mph road reads "-" as before.
    expect(client.lookup(LAT, LNG0 + mLng(310), EAST, MOVING)).toMatchObject({ parallelRoads: true, matchConfidence: 0.6 });
    // Alone on the corridor, then into the stretch beside the 25 mph road.
    expect(client.lookup(LAT, LNG0 + mLng(100), EAST, MOVING)).toMatchObject({ source: 'posted', matchConfidence: 0.95 });
    expect(client.lookup(LAT, LNG0 + mLng(310), EAST, MOVING)).toEqual({ limitMps: mphToMps(35), source: 'statutory', matchConfidence: SIGN_ONLY_CONFIDENCE, parallelRoads: false });
    // On the road leaving it, 9.1 m off the corridor: the car could still be on either, so the corridor's 35.
    expect(client.lookup(besideAt(320), LNG0 + mLng(320), EAST, MOVING)).toMatchObject({ limitMps: mphToMps(35), source: 'statutory' });
    // Further along it, the corridor more than 10 m further away than it: its own 25, posted.
    expect(client.lookup(besideAt(650), LNG0 + mLng(650), EAST, MOVING)).toMatchObject({ limitMps: mphToMps(25), source: 'posted' });
  });

  it('the road stayed on is dropped after an invalid fix, a new trip, or STAY_MAX_M from where it was matched', async () => {
    expect(STAY_MAX_M).toBe(1500);
    await store(keyAt(LAT, LNG0), [road(), beside()]);
    make(fakeApi().api);
    await client.lookupStored(LAT, LNG0, EAST);
    const ambiguous = () => client.lookup(LAT, LNG0 + mLng(310), EAST, MOVING);
    client.lookup(LAT, LNG0 + mLng(100), EAST, MOVING);
    client.lookup(LAT, LNG0, EAST, { gnssValid: false, speedMps: null });
    expect(ambiguous()).toMatchObject({ parallelRoads: true });
    client.lookup(LAT, LNG0 + mLng(100), EAST, MOVING);
    client.resetTrip();
    await client.lookupStored(LAT, LNG0, EAST);
    expect(ambiguous()).toMatchObject({ parallelRoads: true });
    // Matched alone 1.6 km back along the corridor (another tile, held here too): too far to stay on.
    const far = LNG0 + mLng(310) - mLng(1600);
    await store(keyAt(LAT, far), [road({ line: encodePolyline([{ lat: LAT, lng: far - mLng(100) }, { lat: LAT, lng: -122.299 }]) })]);
    await client.lookupStored(LAT, far, EAST);
    expect(client.lookup(LAT, far, EAST, MOVING)).toMatchObject({ source: 'posted' });
    expect(ambiguous()).toMatchObject({ parallelRoads: true });
  });
});

describe('the limit follows a turn onto a faster road', () => {
  const RAD = Math.PI / 180;
  const SLOW = { gnssValid: true, speedMps: 10 };
  /** 27 m/s is 60.4 mph: past a 25's line (28.2) and a 45's (51.4), under a 60's (69.4). */
  const FAST = { gnssValid: true, speedMps: 27 };

  describe('a point answer covers the road it was asked on', () => {
    const answer: PointResponse = { limitMph: 25, source: 'cached', matchConfidence: 0.7, parallelRoads: false, provider: 'aws' };
    /** An untagged residential street along the corridor's line. */
    const street = () => road({ id: 'street', limitMph: null, highway: 'residential' });
    /** An untagged one-way on-ramp leaving the street 120 m east of the start, 20° to its left (bearing 70°). */
    const rampAt = (m: number) => ({ lat: LAT + mLat(m * Math.cos(70 * RAD)), lng: LNG0 + mLng(120 + m * Math.sin(70 * RAD)) });
    const ramp = () => road({ id: 'ramp', limitMph: null, highway: 'motorway_link', oneway: 1, line: encodePolyline([rampAt(0), rampAt(400)]) });

    it("a ramp leaving the street within the answer's reach keeps its own default, sign-only, while the street ahead takes the answer", async () => {
      const { api, lookupPoint } = fakeApi({ segmentsFor: () => [street(), ramp()], fallback: 'aws', point: answer });
      make(api).startTrip(LAT, LNG0, EAST);
      await client.settled();
      for (let m = 0; m <= 80; m += 20) {
        expect(client.lookup(LAT, LNG0 + mLng(m), EAST, SLOW)).toMatchObject({ source: 'statutory', limitMps: mphToMps(25) });
        await client.settled();
      }
      expect(lookupPoint).toHaveBeenCalledTimes(1);
      // The street ahead: the answer.
      expect(client.lookup(LAT, LNG0 + mLng(100), EAST, SLOW)).toEqual({ limitMps: mphToMps(25), source: 'cached', matchConfidence: 0.7, parallelRoads: false });
      // 60 m up the ramp: 20.5 m from the street, inside the answer's 150 m ahead and 20° off its heading.
      const onRamp = rampAt(60);
      const s = client.lookup(onRamp.lat, onRamp.lng, 70, SLOW)!;
      expect(s).toEqual(signOnly(45));
      expect(limitActionable(s)).toBe(false);
    });

    it("a ramp the answer doesn't cover may ask for its own, within the one lookup a prefetch allows", async () => {
      const { api, lookupPoint } = fakeApi({ segmentsFor: () => [street(), ramp()], fallback: 'aws', point: answer });
      make(api).startTrip(LAT, LNG0, EAST);
      await client.settled();
      for (let m = 0; m <= 80; m += 20) {
        client.lookup(LAT, LNG0 + mLng(m), EAST, SLOW);
        await client.settled();
      }
      expect(lookupPoint).toHaveBeenCalledTimes(1);
      // 5 rows up the ramp (its default, sign-only): no second lookup until a prefetch allows one.
      for (let m = 60; m <= 140; m += 20) {
        const at = rampAt(m);
        expect(limitActionable(client.lookup(at.lat, at.lng, 70, SLOW)!)).toBe(false);
        await client.settled();
      }
      expect(lookupPoint).toHaveBeenCalledTimes(1);
      client.prefetch(LAT, LNG0 + mLng(100), EAST);
      await client.settled();
      const next = rampAt(160);
      client.lookup(next.lat, next.lng, 70, SLOW);
      await client.settled();
      expect(lookupPoint).toHaveBeenCalledTimes(2);
      expect(lookupPoint).toHaveBeenLastCalledWith(expect.objectContaining({ lat: next.lat, lng: next.lng }));
    });

    it('a capped match near a truncated tile takes the answer only on the road it was asked on', async () => {
      const { api, lookupPoint } = fakeApi({ truncated: true, segmentsFor: () => [street(), ramp()], fallback: 'aws', point: { ...answer, source: 'posted', matchConfidence: 0.95, provider: 'osm' } });
      make(api).startTrip(LAT, LNG0, EAST);
      await client.settled();
      for (let m = 0; m <= 80; m += 20) {
        client.lookup(LAT, LNG0 + mLng(m), EAST, SLOW);
        await client.settled();
      }
      expect(lookupPoint).toHaveBeenCalledTimes(1);
      expect(client.lookup(LAT, LNG0 + mLng(100), EAST, SLOW)).toMatchObject({ source: 'posted', matchConfidence: 0.95 });
      const onRamp = rampAt(60);
      expect(limitActionable(client.lookup(onRamp.lat, onRamp.lng, 70, SLOW)!)).toBe(false);
    });
  });

  describe("the car's speed against a faster road beside the match", () => {
    const posted25 = { limitMps: mphToMps(25), source: 'posted', matchConfidence: 0.95, parallelRoads: false };
    /** A posted 25 mph street along the corridor's line, the car on it. */
    const street = () => road({ id: 'street', limitMph: 25, highway: 'residential' });
    /** A posted 60 mph one-way motorway eastbound, `northM` north of the street. */
    const motorway = (northM: number) =>
      road({ id: 'motorway', limitMph: 60, highway: 'motorway', oneway: 1, line: encodePolyline([{ lat: LAT + mLat(northM), lng: -122.333 }, { lat: LAT + mLat(northM), lng: -122.299 }]) });

    async function over(segments: LimitSegment[]): Promise<void> {
      await store(keyAt(LAT, LNG0), segments);
      make(fakeApi().api);
      await client.lookupStored(LAT, LNG0, EAST);
    }

    /**
     * A posted 60 mph one-way trunk the car is turning onto, bearing 40° (50° off the eastbound
     * course: past the matcher's 45°, inside `FASTER_ROAD_HEADING_TOL_DEG`), crossing 4 m north of
     * the street 100 m east of the start: 2.6 m from the car there.
     */
    const turnOnto = () => {
      const dir = { e: Math.sin(40 * RAD), n: Math.cos(40 * RAD) };
      const at = (m: number) => ({ lat: LAT + mLat(4 + m * dir.n), lng: LNG0 + mLng(100 + m * dir.e) });
      return road({ id: 'trunk', limitMph: 60, highway: 'trunk', oneway: 1, line: encodePolyline([at(-300), at(300)]) });
    };
    const mps = (v: number) => ({ gnssValid: true, speedMps: mphToMps(v) });

    it("mid-turn onto a 60 mph road, past the street's line: not acted on, and the sign shows 60", async () => {
      expect(FASTER_ROAD_HEADING_TOL_DEG).toBe(60);
      await over([street(), turnOnto()]);
      const fast = client.lookup(LAT, LNG0 + mLng(100), EAST, FAST)!;
      expect(fast).toEqual(signOnly(60));
      expect(limitActionable(fast)).toBe(false);
      expect(limitShown(fast)).toBe(true);
    });

    it("under the street's line, the street's own 25; once given way, held until under the line less 2 mph", async () => {
      await over([street(), turnOnto()]);
      // 27.5 mph: under the 25's line (28.2), over it less 2 (26.2).
      expect(client.lookup(LAT, LNG0 + mLng(100), EAST, mps(27.5))).toEqual(posted25);
      expect(client.lookup(LAT, LNG0 + mLng(101), EAST, FAST)).toEqual(signOnly(60));
      expect(client.lookup(LAT, LNG0 + mLng(102), EAST, mps(27.5))).toEqual(signOnly(60));
      const slow = client.lookup(LAT, LNG0 + mLng(103), EAST, mps(25))!;
      expect(slow).toEqual(posted25);
      expect(limitActionable(slow)).toBe(true);
      expect(client.lookup(LAT, LNG0 + mLng(104), EAST, mps(27.5))).toEqual(posted25);
    });

    it('a car speeding on a street with no faster road it could be on is judged as always', async () => {
      // The motorway 40 m away: out of reach.
      await over([street(), motorway(40)]);
      expect(client.lookup(LAT, LNG0 + mLng(100), EAST, FAST)).toEqual(posted25);
      // A parallel motorway 15 m away, the street matched at 0 m: past the parallel margin, a road of
      // its own (a frontage road beside a motorway).
      await over([street(), motorway(15)]);
      expect(client.lookup(LAT, LNG0 + mLng(100), EAST, FAST)).toEqual(posted25);
      // Westbound, against the one-way motorway 15 m away: the car can't be on it.
      await over([street(), motorway(15)]);
      expect(client.lookup(LAT, LNG0 + mLng(100), 270, FAST)).toEqual(posted25);
      // A 60 mph road crossing 10 m ahead, 90° off the course.
      const cross = road({ id: 'cross', limitMph: 60, highway: 'trunk', line: encodePolyline([{ lat: LAT - mLat(500), lng: LNG0 + mLng(110) }, { lat: LAT + mLat(500), lng: LNG0 + mLng(110) }]) });
      await over([street(), cross]);
      expect(client.lookup(LAT, LNG0 + mLng(100), EAST, FAST)).toEqual(posted25);
      // A slower road beside it changes nothing either.
      const lane = road({ id: 'lane', limitMph: 25, highway: 'residential', line: encodePolyline([{ lat: LAT + mLat(15), lng: -122.333 }, { lat: LAT + mLat(15), lng: -122.299 }]) });
      await over([road({ id: 'street', limitMph: 35, highway: 'secondary' }), lane]);
      expect(client.lookup(LAT, LNG0 + mLng(100), EAST, FAST)).toMatchObject({ source: 'posted', limitMps: mphToMps(35) });
    });

    it("a fill-in naming a higher number for the car's own road is not a faster road", async () => {
      // A posted 30 secondary with an HPMS segment for it 2 m north carrying 35, the car at 40 mph.
      const hpms = road({ id: 'h1', provider: 'hpms', limitMph: 35, highway: 'secondary', line: encodePolyline([{ lat: LAT + mLat(2), lng: -122.333 }, { lat: LAT + mLat(2), lng: -122.299 }]) });
      await over([road({ id: 'street', limitMph: 30, highway: 'secondary' }), hpms]);
      const s = client.lookup(LAT, LNG0 + mLng(100), EAST, mps(40))!;
      expect(s).toMatchObject({ source: 'posted', limitMps: mphToMps(30) });
      expect(limitActionable(s)).toBe(true);
    });
  });

  describe('the road stayed on gives way to a faster one', () => {
    /** An untagged one-way on-ramp east along the corridor's line for 600 m. */
    const ramp = () =>
      road({ id: 'ramp', limitMph: null, highway: 'motorway_link', oneway: 1, line: encodePolyline([{ lat: LAT, lng: LNG0 - mLng(100) }, { lat: LAT, lng: LNG0 + mLng(600) }]) });
    /** The 60 mph mainline, 6 m north of the ramp from 300 m east of the start. */
    const mainline = () =>
      road({ id: 'mainline', limitMph: 60, highway: 'motorway', oneway: 1, line: encodePolyline([{ lat: LAT + mLat(6), lng: LNG0 + mLng(300) }, { lat: LAT + mLat(6), lng: -122.299 }]) });
    const beside = (m: number, opts: { gnssValid: boolean; speedMps: number }) => client.lookup(LAT + mLat(3), LNG0 + mLng(m), EAST, opts);

    it("the ramp's 45 is not carried onto the mainline once the car is past the ramp's line", async () => {
      await store(keyAt(LAT, LNG0), [ramp(), mainline()]);
      make(fakeApi().api);
      await client.lookupStored(LAT, LNG0, EAST);
      // On the ramp alone: its default, sign-only, and the road stayed on.
      expect(client.lookup(LAT, LNG0 + mLng(100), EAST, MOVING)).toEqual(signOnly(45));
      // Beside the mainline under the ramp's line (44.7 mph): still the ramp.
      expect(beside(400, MOVING)).toEqual(signOnly(45));
      // Past the ramp's line (60.4 mph): the mainline's 60, and from then on the mainline is the road stayed on.
      expect(beside(420, FAST)).toEqual(signOnly(60));
      expect(beside(440, MOVING)).toEqual(signOnly(60));
    });
  });
});
