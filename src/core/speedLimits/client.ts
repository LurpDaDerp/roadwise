// The device speed-limit client: tile cache, prefetch along the route, and the once-a-second
// lookup the drive host makes (plan task S2; rev1: I6, I7, I8; R7).
//
// DEVICE ONLY. Not mirrored to the edge function (`scripts/sync-scoring.js` copies `wire`, `tiles`,
// `geometry` and `match` by explicit list; this file must never join it).
//
// The rules this file exists to keep:
//
// - **Battery (§3.5, R7).** A lookup never touches the network, with two bounded exceptions below.
//   The network is used by exactly two calls: `startTrip` (one batch) and `prefetch` (one batch per
//   call — the engine calls it once per `PREFETCH_EVERY_M` = 1000 m). A batch asks only for the
//   prefetch tiles that are neither in memory nor fresh in SQLite, so a commute already cached costs
//   nothing. On top of that, at most one point lookup per prefetch window, and only when the server
//   has said a fallback exists (`fallback: 'aws'`) — without the AWS key it could only ever answer
//   "unknown". Offline: no requests at all. Nothing here runs a timer.
//   The exception: a tile the server sent `filling` (its area is being loaded from OpenStreetMap
//   right now) expires after `fillingRetryMs` (5 s, then 10, 20 and 25 s after each answer), and the
//   first lookup on it after that asks for that one tile again, at most `FILLING_RETRIES_MAX` times
//   per tile per trip — so the sign fills in seconds after the server has loaded a new area instead
//   of a kilometre later. Each ask is a read of what the server already holds, never a new load. A filled tile answers with its full expiry and the retries stop.
//   Every request for a tile that came back filling bypasses the HTTP cache (`fresh`), so the
//   re-ask can never be answered with the cached "filling" reply it is meant to replace.
//   The second: the car on a tile held nowhere (not in memory, not fresh in SQLite) asks for it at
//   once with the batch around the car, then again after `missingRetryMs` (10 s doubling to 2 min)
//   while it stays missing (`needOwn`). A turn off the course the last prefetch looked along, a
//   failed request, or a filling tile whose retries are spent would otherwise leave the sign at "-"
//   until the next kilometre's prefetch.
//   And the warm-up: with each batch, the tile `WARM_AHEAD_M` (3 and 6 km) ahead along the course
//   is asked for too, in its own small request, when it lies in a different fill cell than the car
//   and that cell was not warmed in the last `WARM_REPEAT_MS`. The request makes the server start
//   loading that area from OpenStreetMap minutes before the car gets there, so the tiles the
//   prefetch later asks for there come back filled. A cell already cached here costs nothing.
//   A trip that starts with no course (standing still, or from the phone's cached position before
//   the first fix) asks for the 2x2 block of tiles around the car and warms the fill cells
//   `WARM_AROUND_M` away in eight directions instead, and the first lookup with a course then makes
//   the batch along it (once, not per row) rather than waiting for the next kilometre's prefetch.
// - **Memory (rev1: I7).** At most `MEMORY_TILES` decoded tiles (`store.ts`), each decoded once
//   whether it came from the network or SQLite; recovery's `lookupStored` shares the same LRU and
//   reads each tile from SQLite once, not once per row.
// - **Honesty (§13.2, rev1: I8).** No posted limit is ever guessed or carried past its road. A row
//   without a valid fix is null; a lookup whose tile is not in memory is null (and loads it from
//   SQLite for the next row); a loaded tile with no established road is `unknown`; an established
//   road with no posted limit is its class default, `statutory` (the matcher's table), which the
//   sign shows and nothing scores. The one carry-over: stopped or crawling (valid fix, under 2 m/s,
//   with no course or one the match can't use) within 30 m of the last limit the sign could show.
//   A tile stored from an older road layer (`TILE_DATA_VERSION`) is not used. Standing with no course and nothing carried (the drive's first
//   seconds), the nearest road within 25 m is matched as if heading along it, by the matcher's own
//   rules; no road near, or none with a limit, is null. A server point answer (posted or cached) beats a default.
//   Moving with no course (iOS reports none on a poor sky view, often in slow traffic), no road can
//   be told from another, so none is picked: the sign gets a number only when every road within
//   25 m names the same one (`agreedSample`), as a sign-only sample (shown, never scored); else null.
// - **Confidence.** `matchConfidence` is the matcher's, unaltered — with one exception: a match
//   near a tile the server truncated is capped at `TRUNCATED_CONFIDENCE_CAP` (0.6). The server cuts
//   a dense tile by road class (minor classes first), not by place, so the car's own road can be
//   the one dropped while a more important parallel road survives, and the matcher would name the
//   neighbour's limit at 0.85. The HUD, the alerts and full-weight scoring act on a limit exactly
//   when `limitActionable` holds, and any match below `MATCH_CONFIDENCE_MIN` (0.7) fails it, so
//   ramp, parallel-road and truncated-tile matches (0.6–0.65) never alert or score.
// - **The sign's fallback (`live`).** Where the match is too unsure to act on but a road is there,
//   the sign still shows a limit, sign-only (a `statutory` sample at `SIGN_ONLY_CONFIDENCE`, like a
//   class default: printed, never scored): a ramp alone, or, beside another road (a motorway past
//   its ramps, a street through a shallow fork), the road the car was last matched to alone, while
//   it is still one of those within the parallel margin (`signMatch`). A truncated tile's cap stays.
// - **The car's own speed (`live`).** The nearest road wins the match, so for a few seconds after
//   a turn onto a faster road (fix latency, a lagging course, a car in an acceleration lane) the
//   road just left can still match alone. A speed past an actionable limit's speeding line, with an
//   OpenStreetMap way of a higher limit (posted, or its class default) within `MATCH.RADIUS_M`, no
//   more than `MATCH.PARALLEL_MARGIN_M` farther than the matched road, whose bearing is within
//   `FASTER_ROAD_HEADING_TOL_DEG` of the course, says the car may be on that road: the row is not
//   acted on, and the sign shows the faster road's limit, sign-only. Once it has, it holds on that
//   road until the speed is back under the line less `SPEEDING_END_BUFFER_MPH`, so the sign doesn't
//   flip at the line. A car over the line with no faster road that close (a frontage road beside a
//   motorway, a street beside an arterial) is judged as always. A fill-in (HPMS, the AWS cache)
//   never counts as a faster road: it describes a way, not a road of its own. The road stayed on
//   through an ambiguous
//   stretch gives way the same way: a speed past its line, with a road of a higher limit among
//   those within the parallel margin, makes that road the one stayed on.
// - **Point answers name their road.** An answer covers the road it was asked on (the OpenStreetMap
//   way the match named there, or the nearest one passing the heading test): it stands in for a
//   default, an unknown or a truncated tile's capped match only on that way, or on a way of the
//   same class that is not a ramp; with no road there when asked, only where there is still none.
//   A ramp leaving the road, or a road of another class, keeps its own answer.
// - **Simulation (`persist: false`).** Nothing is written to SQLite: no tile is stored and
//   `purgeExpired` does nothing. Reading tiles already there is harmless and stays allowed.

import { speedingLine, SPEEDING_END_BUFFER_MPH } from '@scoring';

import { limitActionable, limitShown, MATCH_CONFIDENCE_MIN } from '@/core/detectors/common';
import type { LimitSample } from '@/core/engine/types';
import type { Db } from '@/data/db/driver';
import { createTilesRepo } from '@/data/db/tiles';
import { mphToMps, mpsToMph } from '@/lib/units';

import type { SpeedLimitApi } from './api';
import { angleDiffDeg, bboxOf, type BBox, nearBBox, nearestOnPolyline, normalizeDeg } from './geometry';
import { type Candidate, defaultLimitMph, MATCH, matchLimit, type MatchResult, signMatch, type StayOn, validLimit } from './match';
import {
  candidatesNear,
  createTileLru,
  decodeTile,
  type DecodedTile,
  storedIsCurrent,
  type StoredTilePayload,
  TILE_DATA_VERSION,
  truncatedNear,
} from './store';
import { fillCellKey, prefetchSet, tileFor, tileKey } from './tiles';
import { MAX_TILE_TTL_MS, MAX_TILES_PER_REQUEST, type PointResponse } from './wire';

/** Under this speed the car counts as stopped, for stickiness and for the point-lookup trigger. */
export const MIN_MOVING_MPS = 2;
/** A stopped car keeps its last match only within this distance of where it was made (I8). */
export const STICKY_RADIUS_M = 30;
/** Consecutive unknown answers, moving, on a loaded tile, before a point lookup is worth it. */
export const UNKNOWN_ROWS_BEFORE_POINT_LOOKUP = 5;
/**
 * A point answer covers the road from this far behind the point it was asked at to this far
 * ahead, in the direction of travel. The server answers AWS from a route 150 m ahead (B2).
 */
export const POINT_ANSWER_BEHIND_M = 30;
export const POINT_ANSWER_AHEAD_M = 150;
/** Point answers held in memory (a few dozen bytes each). */
export const MAX_POINT_ANSWERS = 16;
/** The most confidence a match near a truncated tile may carry — below `MATCH_CONFIDENCE_MIN`, so never actionable. */
export const TRUNCATED_CONFIDENCE_CAP = 0.6;
/**
 * A truncated tile is kept this long at most. Truncation is deterministic, so re-requesting it
 * every kilometre would re-download the same cut tile; a day lets a server-side fix arrive.
 */
export const TRUNCATED_TILE_TTL_MS = 24 * 3600 * 1000;
/** A tile the server is still filling is kept `fillingRetryMs`, then asked for again on the next lookup on it. */
export const FILLING_RETRY_FIRST_MS = 5_000;
export const FILLING_RETRY_MS = 25_000;
/** How long a filling tile is kept after its `asked`-th re-ask (0 for the first answer): doubling from 5 s up to 25 s. */
export const fillingRetryMs = (asked: number): number => Math.min(FILLING_RETRY_MS, FILLING_RETRY_FIRST_MS * 2 ** asked);
/** How many times one filling tile is asked for again in a trip before the regular prefetch takes over (about 2.5 min). */
export const FILLING_RETRIES_MAX = 8;
/** How far ahead along the course the next fill cells are warmed (see the header). */
export const WARM_AHEAD_M: readonly number[] = [3000, 6000];
/** With no course at the trip's start, the fill cells this far away in any of eight directions are warmed. */
export const WARM_AROUND_M = 3000;
/** A warmed cell is asked about again no sooner than this: a fill the server put off, or one still loading. */
export const WARM_REPEAT_MS = 60_000;
/**
 * The car's own tile, held nowhere (not in memory, not fresh in SQLite, not filling), is asked for
 * at once with the batch around the car, then again this long after each ask, doubling from 10 s
 * to 2 min, while it stays missing (a failed request, a tile the server never sent).
 */
export const MISSING_RETRY_FIRST_MS = 10_000;
export const MISSING_RETRY_MAX_MS = 120_000;
/** The wait after the `asked`-th ask for a missing own tile (1 for the first). */
export const missingRetryMs = (asked: number): number =>
  Math.min(MISSING_RETRY_MAX_MS, MISSING_RETRY_FIRST_MS * 2 ** Math.max(0, asked - 1));
/** The asks a filling tile hands over with once its own retries are spent: the 2-min step. */
const MISSING_ASKS_AT_MAX = 5;
/**
 * A sign-only limit (`signMatch`: a ramp alone, or the road the car stayed on through an ambiguous
 * stretch) is a `statutory` sample at the action gate's own confidence: the sign prints it and
 * nothing is scored against it, exactly like a class default.
 */
export const SIGN_ONLY_CONFIDENCE = MATCH_CONFIDENCE_MIN;
/** The road last matched alone is stayed on through an ambiguous stretch up to this far from where it was matched. */
export const STAY_MAX_M = 1500;
/**
 * A road of a higher limit counts against a match the car is speeding on when its bearing is within
 * this of the course: wider than the matcher's 45°, because mid-turn the course lags the road.
 */
export const FASTER_ROAD_HEADING_TOL_DEG = 60;

export interface SpeedLimitClient {
  /**
   * The limit for this row, from memory only — synchronous, no I/O, called once a second.
   *
   * - `null`: no limit can be stated (invalid fix, no course while moving where the roads nearby
   *   name different limits or none, or the tile is not in memory yet). The engine treats it as
   *   unknown; the HUD shows "—".
   * - `{ source: 'unknown', limitMps: null, matchConfidence: 0 }`: the tile is loaded and no road
   *   with a limit was established.
   * - otherwise a known limit with the matcher's own `matchConfidence`.
   */
  lookup(
    lat: number,
    lng: number,
    course: number,
    opts: { gnssValid: boolean; speedMps: number | null }
  ): LimitSample | null;
  /** `EngineDeps.limits.prefetch` — at most one batch request per call; returns at once. */
  prefetch(lat: number, lng: number, course: number): void;
  /** Recovery / adopt: the limit from SQLite, decoded once per tile through the same LRU. */
  lookupStored(lat: number, lng: number, course: number): Promise<LimitSample | null>;
  /** The one extra batch at trip start (rev1: I6). */
  startTrip(lat: number, lng: number, course: number): void;
  /** End of trip: drop the trip's memory and counters. Work still in flight is stored, not held. */
  resetTrip(): void;
  /** Delete stale tiles from SQLite; the number deleted. Called by H2 on foreground. */
  purgeExpired(): Promise<number>;
  /**
   * `requestsThisTrip` counts every network request (batches and point lookups);
   * `pointLookupsThisTrip` the point lookups among them; `sqliteLoads` the tile reads from SQLite;
   * `truncatedTiles` how many of the tiles in memory the server truncated (for diagnostics).
   */
  stats(): {
    memoryTiles: number;
    requestsThisTrip: number;
    pointLookupsThisTrip: number;
    sqliteLoads: number;
    truncatedTiles: number;
  };
  /** Resolves once no load or request is in flight. For tests and orderly shutdown; never needed per row. */
  settled(): Promise<void>;
}

export interface SpeedLimitClientDeps {
  db: Db;
  api: SpeedLimitApi;
  now: () => number;
  /** False when the device is known to be offline: no request is made. Defaults to online. */
  online?: () => boolean;
  /** Told about a failed request, a rejected reply, or a storage error. Never thrown. */
  onError?: (e: unknown) => void;
  /**
   * False for a simulated drive: nothing is written to SQLite (no tile stored, `purgeExpired` a
   * no-op). Tiles already stored may still be read. Defaults to true.
   */
  persist?: boolean;
  /** The distances ahead to warm (default `WARM_AHEAD_M`); [] turns the warm-up off. */
  warmAheadM?: readonly number[];
}

interface PointAnswer {
  line: Float64Array;
  box: BBox;
  /** The course the answer was asked for: it applies in this direction only. */
  heading: number;
  /** The road it was asked on (`roadOf`), or null when none was there: it applies to that road only (`answerFits`). */
  road: Road | null;
  sample: LimitSample;
}

/** An OpenStreetMap way, by its key and class. */
interface Road {
  key: string;
  highway: string;
}

interface TripCounters {
  requests: number;
  points: number;
  sqliteLoads: number;
}

const M_PER_DEG = 111_320;
const DEG = Math.PI / 180;

function metresBetween(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const x = (bLng - aLng) * Math.cos(((aLat + bLat) / 2) * DEG) * M_PER_DEG;
  const y = (bLat - aLat) * M_PER_DEG;
  return Math.hypot(x, y);
}

function offset(lat: number, lng: number, bearingDeg: number, m: number): [number, number] {
  const dLat = (m * Math.cos(bearingDeg * DEG)) / M_PER_DEG;
  const dLng = (m * Math.sin(bearingDeg * DEG)) / (Math.max(Math.cos(lat * DEG), 1e-6) * M_PER_DEG);
  return [lat + dLat, lng + dLng];
}

function toSample(r: MatchResult): LimitSample {
  return {
    limitMps: r.limitMph === null ? null : mphToMps(r.limitMph),
    source: r.source,
    matchConfidence: r.matchConfidence,
    parallelRoads: r.parallelRoads,
  };
}

const finite = (...xs: number[]): boolean => xs.every(Number.isFinite);

/** A row's answer, the match it came from (null when a point answer gave it) and the candidates read. */
interface Evaluated {
  sample: LimitSample;
  /** A truncated tile held the match below the gate. */
  capped: boolean;
  result: MatchResult | null;
  cands: Candidate[];
  /** The row's actionable limit gave way to a faster road beside it (`fasterRoad`): a sign-only sample over a posted match. */
  faster?: true;
}

/** A road established on its own: a limit, nothing beside it in doubt, at or above the action gate. */
const alone = (r: MatchResult): r is Exclude<MatchResult, { source: 'unknown' }> =>
  r.source !== 'unknown' && !r.parallelRoads && r.matchConfidence >= MATCH_CONFIDENCE_MIN;

/** A limit the sign shows and nothing scores (`SIGN_ONLY_CONFIDENCE`). */
const signOnly = (limitMph: number): LimitSample => ({
  limitMps: mphToMps(limitMph),
  source: 'statutory',
  matchConfidence: SIGN_ONLY_CONFIDENCE,
  parallelRoads: false,
});

/** The candidate's bearing is within `tolDeg` of the course in a direction it may be driven (the matcher's heading test, any width). */
function headingWithin(course: number, c: Candidate, tolDeg: number): boolean {
  if (!Number.isFinite(c.bearingDeg)) return false;
  const along = angleDiffDeg(course, c.bearingDeg) <= tolDeg;
  const against = angleDiffDeg(course, c.bearingDeg + 180) <= tolDeg;
  return c.oneway === 1 ? along : c.oneway === -1 ? against : along || against;
}

/** The limit a road names: its own posted one, or for an OpenStreetMap way its class default; null for none. */
function namedLimit(c: { provider: string; limitMph: number | null; highway: string }): number | null {
  return validLimit(c.limitMph) ?? (c.provider === 'osm' ? defaultLimitMph(c.highway) : null);
}

/** Within the matcher's radius. */
const inRadius = (c: Candidate): boolean => Number.isFinite(c.distanceM) && c.distanceM <= MATCH.RADIUS_M;

/** The OpenStreetMap way a match is about: the one it names, else the nearest one passing the heading test; null for none. */
function roadOf(result: MatchResult | null, cands: readonly Candidate[], course: number): Road | null {
  const named = result?.key?.startsWith('osm:') ? cands.find((c) => c.key === result.key) : undefined;
  const road =
    named ??
    cands
      .filter((c) => c.provider === 'osm' && inRadius(c) && headingWithin(course, c, MATCH.HEADING_TOL_DEG))
      .sort((a, b) => a.distanceM - b.distanceM || (a.key < b.key ? -1 : 1))[0];
  return road ? { key: road.key, highway: road.highway } : null;
}

/**
 * A point answer asked on `asked` stands for the match on `here`: the same way, or a way of the same
 * class that is not a ramp; asked where no road was, only where there is still none.
 */
function answerFits(asked: Road | null, here: Road | null): boolean {
  if (here === null || asked === null) return here === asked;
  return asked.key === here.key || (asked.highway === here.highway && !here.highway.endsWith('_link'));
}

export function createSpeedLimitClient(deps: SpeedLimitClientDeps): SpeedLimitClient {
  const { db, api, now } = deps;
  const repo = createTilesRepo(db);
  const isOnline = (): boolean => deps.online?.() ?? true;
  const persist = deps.persist ?? true;
  const warmAheadM = deps.warmAheadM ?? WARM_AHEAD_M;
  const report = (e: unknown): void => {
    try {
      deps.onError?.(e);
    } catch {
      // A broken reporter must not break the drive.
    }
  };

  const lru = createTileLru();
  /** SQLite reads in progress, so concurrent callers share one read per tile. */
  const pending = new Map<string, Promise<DecodedTile | null>>();
  /** Tiles known to be absent (or stale, or unreadable) in SQLite this trip: not re-read per row. */
  const absent = new Set<string>();
  /** Tiles requested from the network and not yet answered. */
  const inFlight = new Set<string>();
  /** Tiles that arrived `filling`, by the instant they expire; and how often each was asked again this trip. */
  const filling = new Map<string, number>();
  const fillingRetries = new Map<string, number>();
  /** Fill cells warmed this trip, by when. */
  const warmed = new Map<string, number>();
  /** Own tiles found missing and asked for this trip: how often, and when last (`missingRetryMs`). */
  const missing = new Map<string, { n: number; at: number }>();
  /** All outstanding async work, for `settled`. */
  const work = new Set<Promise<unknown>>();
  const pointAnswers: PointAnswer[] = [];

  /** Bumped by `resetTrip`; work begun under an older generation stores but does not hold. */
  let generation = 0;
  let counters: TripCounters = { requests: 0, points: 0, sqliteLoads: 0 };
  /** The server's word on point lookups, from the last batch. Survives trips: it is server config. */
  let fallback: 'aws' | null = null;
  /** One point lookup per prefetch window (R7); granted by `startTrip` and each `prefetch`. */
  let pointAllowed = false;
  let pointInFlight = false;
  let unknownRun = 0;
  /** The last limit the sign could show (`limitShown`), and where: what a stopped or slow car keeps. */
  let last: { lat: number; lng: number; sample: LimitSample } | null = null;
  /** The road last matched alone (no road beside it in doubt), and where: what `signMatch` stays on. */
  let stay: (StayOn & { lat: number; lng: number }) | null = null;
  /** The faster road the last row with a known speed gave way to (`fasterRoad`), or null. */
  let fasterKey: string | null = null;
  /** The last batch was made with no course: the first row with one asks for the tiles ahead. */
  let courselessBatch = false;

  function track<T>(p: Promise<T>): Promise<T> {
    work.add(p);
    void p.finally(() => work.delete(p)).catch(() => undefined);
    return p;
  }

  /** A fresh tile from memory (counts as a use); a stale one is dropped. */
  function memoryTile(key: string): DecodedTile | undefined {
    const t = lru.get(key);
    if (t && t.expiresAt <= now()) {
      lru.delete(key);
      return undefined;
    }
    return t;
  }

  /** Every fresh tile in memory; stale ones are dropped, never matched against. */
  function freshTiles(): DecodedTile[] {
    const t = now();
    const out: DecodedTile[] = [];
    for (const tile of [...lru.values()]) {
      if (tile.expiresAt > t) out.push(tile);
      else lru.delete(tile.key);
    }
    return out;
  }

  function hold(tile: DecodedTile, gen: number): void {
    if (gen === generation) lru.set(tile);
  }

  /** Read one tile from SQLite into memory, once, sharing the read with concurrent callers. */
  function loadFromSqlite(key: string): Promise<DecodedTile | null> {
    const held = memoryTile(key);
    if (held) return Promise.resolve(held);
    const inProgress = pending.get(key);
    if (inProgress) return inProgress;
    if (absent.has(key)) return Promise.resolve(null);

    const gen = generation;
    const trip = counters;
    trip.sqliteLoads += 1;
    const p = (async () => {
      try {
        const row = await repo.getTile<unknown>(key, now());
        // A tile from an older road layer is not used: it is fetched again (`TILE_DATA_VERSION`).
        const tile = row && storedIsCurrent(row.segments) ? decodeTile(key, row.expires_at, row.segments) : null;
        if (!tile) {
          if (gen === generation) absent.add(key);
          return null;
        }
        hold(tile, gen);
        return tile;
      } catch (e) {
        report(e);
        if (gen === generation) absent.add(key);
        return null;
      }
    })();
    pending.set(key, p);
    // `p` never rejects (errors are reported above), so this chain cannot either.
    void p.then(() => {
      if (pending.get(key) === p) pending.delete(key);
    });
    return track(p);
  }

  /** One batch for whichever of `keys` are neither in memory, in flight, nor fresh in SQLite. */
  async function runBatch(keys: string[], gen: number, trip: TripCounters): Promise<void> {
    const candidates = keys.filter((k) => !memoryTile(k) && !inFlight.has(k));
    if (candidates.length === 0) return;
    for (const k of candidates) inFlight.add(k);
    try {
      const need: string[] = [];
      for (const k of candidates) {
        if (gen !== generation) return;
        if (!(await loadFromSqlite(k))) need.push(k);
      }
      // Offline, the SQLite preload above still ran (the tiles ahead serve an offline drive); only
      // the request is skipped. And a trip reset meanwhile: the request would serve nobody.
      if (need.length === 0 || gen !== generation || !isOnline()) return;

      trip.requests += 1;
      // A tile the server sent `filling` (still standing, or asked again) is never answered from an
      // HTTP cache: the cached copy is the old "filling" reply the request exists to replace.
      const fresh = need.some((k) => filling.has(k) || fillingRetries.has(k));
      const res = await (fresh ? api.getTiles(need, { fresh: true }) : api.getTiles(need));
      fallback = res.fallback;
      const t = now();
      for (const tile of res.tiles) {
        if (!need.includes(tile.tile)) continue; // not asked for: not trusted
        const expiresAt = Math.min(
          tile.expiresAt,
          t + (tile.filling ? fillingRetryMs(fillingRetries.get(tile.tile) ?? 0) : tile.truncated ? TRUNCATED_TILE_TTL_MS : MAX_TILE_TTL_MS)
        );
        if (tile.filling) filling.set(tile.tile, expiresAt);
        else filling.delete(tile.tile);
        const payload: StoredTilePayload = { v: TILE_DATA_VERSION, truncated: tile.truncated, segments: tile.segments };
        if (persist) {
          try {
            await repo.putTile(tile.tile, expiresAt, payload);
          } catch (e) {
            report(e); // still usable from memory for this trip
          }
        }
        const decoded = decodeTile(tile.tile, expiresAt, payload, true);
        if (!decoded) continue;
        absent.delete(tile.tile);
        hold(decoded, gen);
      }
    } catch (e) {
      report(e);
    } finally {
      for (const k of candidates) inFlight.delete(k);
    }
  }

  function batch(lat: number, lng: number, course: number, start = false): void {
    pointAllowed = true;
    // Not gated on being online: `runBatch` preloads the tiles ahead from SQLite either way.
    if (!finite(lat, lng)) return;
    courselessBatch = !(course >= 0) || !Number.isFinite(course);
    const keys = prefetchSet(lat, lng, course).map(tileKey);
    void track(runBatch(keys, generation, counters));
    if (courselessBatch) {
      if (start) warmAround(lat, lng);
    } else warm(lat, lng, [normalizeDeg(course)], warmAheadM);
  }

  /** With no course, the fill cells within `WARM_AROUND_M` in any direction (see the header). */
  function warmAround(lat: number, lng: number): void {
    if (warmAheadM.length === 0) return;
    warm(lat, lng, [0, 45, 90, 135, 180, 225, 270, 315], [WARM_AROUND_M]);
  }

  /**
   * The warm-up (see the header): one request for the tiles at `distances` along `bearings` that lie
   * in other fill cells, split into requests of at most `MAX_TILES_PER_REQUEST` (far north, the eight
   * points around the car can reach more cells than one request may carry).
   */
  function warm(lat: number, lng: number, bearings: readonly number[], distances: readonly number[]): void {
    if (!isOnline()) return;
    const here = fillCellKey(lat, lng);
    const t = now();
    const keys: string[] = [];
    for (const [b, m] of bearings.flatMap((b) => distances.map((m) => [b, m] as const))) {
      const [wLat, wLng] = offset(lat, lng, b, m);
      if (!finite(wLat, wLng) || Math.abs(wLat) > 85 || Math.abs(wLng) > 180) continue;
      const cell = fillCellKey(wLat, wLng);
      const at = warmed.get(cell);
      if (cell === here || (at !== undefined && t - at < WARM_REPEAT_MS)) continue;
      warmed.set(cell, t);
      keys.push(tileKey(tileFor(wLat, wLng)));
    }
    for (let i = 0; i < keys.length; i += MAX_TILES_PER_REQUEST) void track(runBatch(keys.slice(i, i + MAX_TILES_PER_REQUEST), generation, counters));
  }

  /**
   * The one network call a lookup may make: the car's own tile arrived `filling` and has now
   * expired, so ask for it alone again (bounded per tile per trip). Nothing else — the prefetch
   * every kilometre re-requests every expired tile anyway.
   */
  function retryFilling(key: string): void {
    const until = filling.get(key);
    if (until === undefined || now() < until || inFlight.has(key) || !isOnline()) return;
    filling.delete(key);
    const n = (fillingRetries.get(key) ?? 0) + 1;
    if (n > FILLING_RETRIES_MAX) {
      // Spent: from here the tile is a missing one, asked for every 2 minutes (`needOwn`).
      missing.set(key, { n: MISSING_ASKS_AT_MAX, at: now() });
      return;
    }
    fillingRetries.set(key, n);
    void track(runBatch([key], generation, counters));
  }

  /**
   * The car is on a tile held nowhere in memory: read it from SQLite, and when it is not there
   * either, ask for it now with the batch around the car (`batch`), not a kilometre later at the
   * next prefetch. That happens after a turn off the course the last prefetch looked along, after a
   * failed request, and once a filling tile's retries are spent. A filling tile keeps its own
   * schedule (`retryFilling`); a missing one is asked for again after `missingRetryMs`.
   */
  function needOwn(key: string, lat: number, lng: number, course: number): void {
    const gen = generation;
    void track(
      loadFromSqlite(key).then((tile) => {
        if (tile !== null || gen !== generation || inFlight.has(key) || !isOnline()) return;
        if (filling.has(key)) {
          retryFilling(key);
          return;
        }
        const t = now();
        const asked = missing.get(key);
        if (asked !== undefined && t - asked.at < missingRetryMs(asked.n)) return;
        missing.set(key, { n: (asked?.n ?? 0) + 1, at: t });
        batch(lat, lng, course);
      })
    );
  }

  /** Point answers that cover this position in this direction and were asked on this road (`answerFits`); the nearest one's sample. */
  function pointAnswerAt(lat: number, lng: number, course: number, road: Road | null): LimitSample | null {
    const p = { lat, lng };
    let best: { d: number; sample: LimitSample } | null = null;
    for (const a of pointAnswers) {
      if (!nearBBox(p, a.box, MATCH.RADIUS_M)) continue;
      if (!answerFits(a.road, road)) continue;
      if (angleDiffDeg(course, a.heading) > MATCH.HEADING_TOL_DEG) continue;
      const { distanceM } = nearestOnPolyline(p, a.line);
      if (distanceM <= MATCH.RADIUS_M && (!best || distanceM < best.d)) best = { d: distanceM, sample: a.sample };
    }
    return best?.sample ?? null;
  }

  function keepPointAnswer(lat: number, lng: number, heading: number, road: Road | null, res: PointResponse): void {
    // Only an established limit is kept. `unknown` is not, and neither is `statutory`, which M3
    // never shows (R17) and which the matcher's sources could not carry honestly.
    if (res.source !== 'posted' && res.source !== 'cached') return;
    const [aLat, aLng] = offset(lat, lng, heading, -POINT_ANSWER_BEHIND_M);
    const [bLat, bLng] = offset(lat, lng, heading, POINT_ANSWER_AHEAD_M);
    const line = new Float64Array([aLat, aLng, bLat, bLng]);
    pointAnswers.push({
      line,
      box: bboxOf(line),
      heading,
      road,
      sample: {
        limitMps: mphToMps(res.limitMph),
        source: res.source,
        matchConfidence: res.matchConfidence,
        parallelRoads: res.parallelRoads,
      },
    });
    if (pointAnswers.length > MAX_POINT_ANSWERS) pointAnswers.shift();
  }

  /** Ask the server for this point's limit; `road` is the road the row was on, which the answer then covers. */
  function maybePointLookup(lat: number, lng: number, course: number, road: Road | null): void {
    if (fallback !== 'aws' || !pointAllowed || pointInFlight || !isOnline()) return;
    pointAllowed = false;
    pointInFlight = true;
    unknownRun = 0;
    const trip = counters;
    trip.requests += 1;
    trip.points += 1;
    const heading = normalizeDeg(course);
    void track(
      (async () => {
        try {
          const res = await api.lookupPoint({ lat, lng, heading, radiusM: MATCH.RADIUS_M });
          keepPointAnswer(lat, lng, heading, road, res);
        } catch (e) {
          report(e);
        } finally {
          pointInFlight = false;
        }
      })()
    );
  }

  /**
   * Match against every fresh tile in memory near the point (plus `own`, when given, even if it
   * has since been evicted). A point answer covering the position, asked on the same road
   * (`answerFits`), is used when the match is unknown, or when it is capped. `capped` is true when a
   * truncated tile nearby held the match to `TRUNCATED_CONFIDENCE_CAP` and no point answer replaced
   * it — the point-lookup trigger counts that row as unknown.
   */
  function evaluate(lat: number, lng: number, course: number, own?: DecodedTile): Evaluated {
    const tiles = freshTiles();
    if (own && own.expiresAt > now() && !tiles.includes(own)) tiles.push(own);
    const p = { lat, lng };
    const cands = candidatesNear(tiles, p, MATCH.RADIUS_M);
    const result = matchLimit(course, cands);
    const fromPoint = (): LimitSample | null =>
      course >= 0 && pointAnswers.length > 0 ? pointAnswerAt(lat, lng, normalizeDeg(course), roadOf(result, cands, normalizeDeg(course))) : null;
    if (result.source === 'unknown' || result.source === 'statutory') {
      // A server point answer is posted or cached: it beats no answer and beats a class default.
      const answer = fromPoint();
      if (answer) return { sample: answer, capped: false, result: null, cands };
      return { sample: toSample(result), capped: false, result, cands };
    }
    const sample = toSample(result);
    if (truncatedNear(tiles, p, MATCH.RADIUS_M)) {
      // The server's point answer beats a capped match: its candidate query is not truncated, so
      // it sees the road the tile may have dropped. This is what the capped row's lookup was for.
      const answer = fromPoint();
      if (answer) return { sample: answer, capped: false, result: null, cands };
      return {
        sample: { ...sample, matchConfidence: Math.min(sample.matchConfidence, TRUNCATED_CONFIDENCE_CAP) },
        capped: true,
        result,
        cands,
      };
    }
    return { sample, capped: false, result, cands };
  }

  /**
   * `evaluate` for the drive's own rows, with the sign's fallback. Where the match is too unsure to
   * act on but not for want of a road (a ramp, or a road beside the car's), the sign shows what
   * `signMatch` names, sign-only (`SIGN_ONLY_CONFIDENCE`): the road as if alone, or else the road
   * the car was last matched to alone, while it is still one of those it may be on and within
   * `STAY_MAX_M` of where it was. A road matched alone becomes the one to stay on. A match held
   * down by a truncated tile stays down (the car's road may be the one the server dropped).
   *
   * The car's speed (mph; null when unknown) weighs in twice (see the header): an actionable limit
   * the car is past the speeding line of gives way to a faster road beside it (`fasterRoad`), and so
   * does the road stayed on (`overtaken`).
   */
  function live(lat: number, lng: number, course: number, speedMph: number | null): Evaluated {
    const e = evaluate(lat, lng, course);
    if (speedMph !== null) {
      const faster = limitActionable(e.sample) ? fasterRoad(e, course, speedMph) : null;
      fasterKey = faster?.key ?? null;
      if (faster !== null) return { ...e, sample: signOnly(faster.limitMph), faster: true };
    }
    if (limitShown(e.sample)) {
      if (e.result !== null && alone(e.result)) keepStay(e.result.key, e.cands, lat, lng);
      return e;
    }
    if (e.capped || e.result === null) return e;
    const single = signMatch(course, e.cands, null);
    if (alone(single)) {
      keepStay(single.key, e.cands, lat, lng);
      return { ...e, sample: signOnly(single.limitMph) };
    }
    if (stay !== null && metresBetween(stay.lat, stay.lng, lat, lng) <= STAY_MAX_M) {
      if (speedMph !== null) stay = overtaken(stay, e.cands, course, speedMph, lat, lng);
      const kept = signMatch(course, e.cands, stay);
      if (alone(kept)) return { ...e, sample: signOnly(kept.limitMph) };
    }
    return e;
  }

  /**
   * The car is past the speeding line of the row's actionable limit (or, on the road the last row
   * gave way to, `fasterKey`, past that line less `SPEEDING_END_BUFFER_MPH`): the nearest other
   * OpenStreetMap way within `MATCH.RADIUS_M`, and no more than `MATCH.PARALLEL_MARGIN_M` farther
   * than the matched road, whose bearing is within `FASTER_ROAD_HEADING_TOL_DEG` of the course and
   * whose limit (`namedLimit`) is higher, which the car may be on instead; null when the car is under
   * the line or no such road is there.
   */
  function fasterRoad(e: Evaluated, course: number, speedMph: number): { key: string; limitMph: number } | null {
    if (e.sample.limitMps === null) return null;
    const limitMph = Math.round(mpsToMph(e.sample.limitMps));
    const line = speedingLine(limitMph);
    if (!(speedMph > line - SPEEDING_END_BUFFER_MPH)) return null;
    const own = roadOf(e.result, e.cands, course);
    const matched = e.cands.find((c) => c.key === e.result?.key) ?? e.cands.find((c) => c.key === own?.key);
    const reach = (matched?.distanceM ?? 0) + MATCH.PARALLEL_MARGIN_M;
    let best: { d: number; key: string; limitMph: number } | null = null;
    for (const c of e.cands) {
      if (c.provider !== 'osm' || !inRadius(c) || c.distanceM > reach || c.key === e.result?.key || c.key === own?.key) continue;
      if (!(speedMph > line) && c.key !== fasterKey) continue;
      if (!headingWithin(course, c, FASTER_ROAD_HEADING_TOL_DEG)) continue;
      const named = namedLimit(c);
      if (named === null || named <= limitMph) continue;
      if (best === null || c.distanceM < best.d) best = { d: c.distanceM, key: c.key, limitMph: named };
    }
    return best === null ? null : { key: best.key, limitMph: best.limitMph };
  }

  /**
   * The road stayed on, unless the car is past its limit's speeding line and an OpenStreetMap way of
   * a higher limit is among those within `MATCH.PARALLEL_MARGIN_M` of the nearest one passing the
   * heading test: then the nearest such way, which becomes the one stayed on.
   */
  function overtaken(
    s: StayOn & { lat: number; lng: number },
    cands: readonly Candidate[],
    course: number,
    speedMph: number,
    lat: number,
    lng: number
  ): StayOn & { lat: number; lng: number } {
    const stayed = namedLimit({ provider: 'osm', limitMph: s.limitMph, highway: s.highway });
    if (stayed === null || !(speedMph > speedingLine(stayed))) return s;
    const roads = cands
      .filter((c) => c.provider === 'osm' && inRadius(c) && headingWithin(course, c, MATCH.HEADING_TOL_DEG))
      .sort((a, b) => a.distanceM - b.distanceM || (a.key < b.key ? -1 : 1));
    const nearest = roads[0];
    if (nearest === undefined) return s;
    const faster = roads.find((c) => {
      const named = namedLimit(c);
      return c.distanceM <= nearest.distanceM + MATCH.PARALLEL_MARGIN_M && named !== null && named > stayed;
    });
    return faster === undefined ? s : { key: faster.key, highway: faster.highway, limitMph: faster.limitMph, lat, lng };
  }

  /** The road an answer names, kept to stay on when it is an OpenStreetMap way. */
  function keepStay(key: string, cands: readonly Candidate[], lat: number, lng: number): void {
    const road = key.startsWith('osm:') ? cands.find((c) => c.key === key) : undefined;
    if (road) stay = { key, highway: road.highway, limitMph: road.limitMph, lat, lng };
  }

  /**
   * A standing car with no course: the limit of the nearest road in memory, matched as if heading
   * along it (against its digitised direction for a reverse one-way). The matcher's own rules then
   * apply: a cross street fails the heading test, a close parallel road lowers the confidence.
   * Null when no road is near or none establishes a limit.
   */
  function standingSample(lat: number, lng: number): LimitSample | null {
    let road: { distanceM: number; bearingDeg: number; oneway: number } | null = null;
    for (const c of candidatesNear(freshTiles(), { lat, lng }, MATCH.RADIUS_M)) {
      if (c.provider !== 'osm' || !Number.isFinite(c.bearingDeg) || c.distanceM > MATCH.RADIUS_M) continue;
      if (road === null || c.distanceM < road.distanceM) road = c;
    }
    if (road === null) return null;
    const along = road.oneway === -1 ? road.bearingDeg + 180 : road.bearingDeg;
    const { sample } = live(lat, lng, normalizeDeg(along), null);
    return sample.limitMps === null ? null : sample;
  }

  /**
   * A moving car with no course: no road can be told from another by heading, so none is picked.
   * The limit every road within `MATCH.RADIUS_M` names (its posted limit, or for an untagged OSM
   * road its class default; a fill-in with a limit names its own) when they all name the same one,
   * as a sign-only sample (`signOnly`: shown, never scored, like a class default). Null when no road
   * is near, any road names none or another number, the roads are past `MATCH.MAX_CANDIDATES`, or
   * a truncated tile may have dropped the car's road.
   */
  function agreedSample(lat: number, lng: number): LimitSample | null {
    const tiles = freshTiles();
    const p = { lat, lng };
    if (truncatedNear(tiles, p, MATCH.RADIUS_M)) return null;
    const cands = candidatesNear(tiles, p, MATCH.RADIUS_M);
    if (cands.length === 0 || cands.length > MATCH.MAX_CANDIDATES) return null;
    let agreed: number | null = null;
    for (const c of cands) {
      const own = validLimit(c.limitMph);
      // A fill-in (HPMS, the AWS cache) without a limit says nothing about any road.
      if (c.provider !== 'osm' && own === null) continue;
      const named = own ?? defaultLimitMph(c.highway);
      if (named === null || (agreed !== null && named !== agreed)) return null;
      agreed = named;
    }
    return agreed === null ? null : signOnly(agreed);
  }

  return {
    lookup(lat, lng, course, { gnssValid, speedMps }) {
      // No valid fix: the position is the last fix's and the course is -1. Nothing is known, and
      // the previous match must not come back when the fix does (I8: the tunnel).
      if (!gnssValid || !finite(lat, lng)) {
        last = null;
        stay = null;
        unknownRun = 0;
        return null;
      }
      const moving = speedMps !== null && speedMps >= MIN_MOVING_MPS;
      const slow = speedMps !== null && speedMps < MIN_MOVING_MPS;
      /** Stopped or crawling within 30 m of the last limit shown: that limit (its course says little). */
      const held = (): LimitSample | null =>
        slow && last && metresBetween(last.lat, last.lng, lat, lng) <= STICKY_RADIUS_M ? last.sample : null;

      if (!(course >= 0) || !Number.isFinite(course)) {
        unknownRun = 0;
        const kept = held();
        if (kept) return kept;
        const own = tileKey(tileFor(lat, lng));
        if (memoryTile(own) === undefined) {
          needOwn(own, lat, lng, course);
          return null;
        }
        // Moving with no course: only a limit every road here agrees on (never a road picked).
        if (moving) {
          const agreed = agreedSample(lat, lng);
          if (agreed !== null) last = { lat, lng, sample: agreed };
          return agreed;
        }
        // Standing with nothing carried (a drive's first seconds): the nearest road's own limit.
        const standing = standingSample(lat, lng);
        if (standing !== null && limitShown(standing)) last = { lat, lng, sample: standing };
        return standing;
      }

      // The trip's last batch had no course (a start standing still): the tiles ahead now that there is one.
      if (courselessBatch) batch(lat, lng, course);

      const key = tileKey(tileFor(lat, lng));
      const loaded = memoryTile(key) !== undefined;
      // Not in memory: from SQLite, else from the network at once (`needOwn`).
      if (!loaded) needOwn(key, lat, lng, course);
      const e = live(lat, lng, course, speedMps === null ? null : mpsToMph(speedMps));
      const { sample, capped } = e;

      if (!loaded) {
        // The car's own tile is not here yet. A neighbour's buffered segment may still establish
        // the road; short of that, nothing can be said — null, not a (possibly false) unknown.
        unknownRun = 0;
        if (sample.limitMps === null) return held();
        if (limitShown(sample)) last = { lat, lng, sample };
        return sample;
      }

      // A crawl's course is noise: a match the sign can't show keeps the last limit within 30 m.
      const out = limitShown(sample) ? sample : (held() ?? sample);
      if (limitShown(out)) last = { lat, lng, sample: out };
      // A default is a gap the server's point answer may fill with a posted limit, like unknown. A
      // row that gave way to a faster road is not: its match was posted, so an answer adds nothing.
      if ((sample.source === 'unknown' || sample.source === 'statutory' || capped) && moving && e.faster !== true) {
        unknownRun += 1;
        if (unknownRun >= UNKNOWN_ROWS_BEFORE_POINT_LOOKUP) maybePointLookup(lat, lng, course, roadOf(e.result, e.cands, normalizeDeg(course)));
      } else {
        unknownRun = 0;
      }
      return out;
    },

    prefetch(lat, lng, course) {
      batch(lat, lng, course);
    },

    // Evaluates against the LRU as it stands when the read resumes, plus the row's own tile
    // explicitly. The own tile is therefore always matched, but its neighbours are whatever is
    // held at that moment: with more than 12 tiles' rows in flight at once, a neighbour's buffered
    // segment can have been evicted. Recovery awaits rows sequentially, which is exact; a future
    // parallel caller must keep to that, or batch rows by tile.
    async lookupStored(lat, lng, course) {
      if (!finite(lat, lng)) return null;
      const tile = await loadFromSqlite(tileKey(tileFor(lat, lng)));
      if (!tile) return null;
      return evaluate(lat, lng, course, tile).sample;
    },

    startTrip(lat, lng, course) {
      batch(lat, lng, course, true);
    },

    resetTrip() {
      generation += 1;
      counters = { requests: 0, points: 0, sqliteLoads: 0 };
      lru.clear();
      pending.clear();
      absent.clear();
      filling.clear();
      fillingRetries.clear();
      warmed.clear();
      missing.clear();
      courselessBatch = false;
      pointAllowed = false;
      unknownRun = 0;
      last = null;
      stay = null;
      fasterKey = null;
    },

    purgeExpired() {
      return persist ? repo.purgeExpired(now()) : Promise.resolve(0);
    },

    // Diagnostics only: `truncatedTiles` copies the LRU. Nothing on the per-row path calls this.
    stats() {
      return {
        memoryTiles: lru.size,
        requestsThisTrip: counters.requests,
        pointLookupsThisTrip: counters.points,
        sqliteLoads: counters.sqliteLoads,
        truncatedTiles: [...lru.values()].filter((t) => t.truncated).length,
      };
    },

    async settled() {
      while (work.size > 0) await Promise.allSettled([...work]);
    },
  };
}
