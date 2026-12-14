/** @jest-environment node */
import { createFakeDriveDetect, createFakeDriveSense, type DriveDetectApi } from '@drive-sense';
import { IDLE_END_S } from '@scoring';

import type { AlertDecision } from '@/core/alerts/types';
import type { AlertPlayer } from '@/core/alerts/player';
import { createDetectors } from '@/core/detectors';
import { inHand, T0 } from '@/core/detectors/__fixtures__/rows';
import { rows, START, TZ } from '@/core/engine/__fixtures__/drives';
import { appendRow, createSession } from '@/core/engine/session';
import type { FeatureRow, LimitSample } from '@/core/engine/types';
import type { SpeedLimitClient } from '@/core/speedLimits/client';
import type { WatchSpot } from '@/core/spots/types';
import { createSqlJsDb } from '@/data/db/__fixtures__/sqljsDriver';
import { createEventsRepo, createQueueRepo, createSamplesRepo, createSettingsRepo, createTripsRepo, migrate, type Db } from '@/data/db';
import type { DriveDisplay, DriveDisplayState } from '@/drive/display';
import { speedTintOf } from '@/drive/displayTint';
import { speedingExcess } from '@/ui/drive/halo';
import { isManualDrop, readDropNotice, writeDropNotice } from '@/drive/dropNotice';
import {
  createDriveHost,
  DriveEndFailedError,
  type DriveHostDashcam,
  finishPendingCancel,
  JOURNAL_LINK_KEY,
  MAX_JOURNAL_REPLAY_ROWS,
  PUSH_START_RETRY_MS,
  PUSH_START_WAIT_MS,
  type PushToStartOutcome,
  type PushToStartRequest,
  UNITS_KEY,
} from '@/drive/host';
import { BREAK_KEY } from '@/drive/breakWatch';
import { ROAD_EASE_MS } from '@/drive/roadHold';
import { WEATHER_HOLD_KEY } from '@/drive/weatherWatch';
import { CANCEL_KEY } from '@/drive/cancel';
import { NOT_DRIVING_BUDGET_MS, NOT_DRIVING_KEY, readBudget } from '@/drive/notDriving';
import type { Scheduler } from '@/drive/ticks';
import { WAIT_COUNTDOWN_MS, WAIT_POPUP_MS, WAIT_TOTAL_MS } from '@/drive/waiting';
import { PARKED_CAR_LEFT_KEY, readParkedSpot } from '@/features/parked/model';
import { PLACES_KEY } from '@/features/places/model';
import { answer, seriesBody, type StepValues } from '@/features/weather/__fixtures__/roadSeries';
import type { DangerAlert } from '@/features/weather/danger';
import type { FetchLike, WeatherReading } from '@/features/weather/openMeteo';
import { attachSummaryNotifier, type SummaryNotificationPort, type SummaryRequest } from '@/features/drive/summaryNotifier';

jest.mock('expo-notifications', () => ({}));

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const M_PER_DEG_LNG = 111_194.93 * Math.cos((START.lat * Math.PI) / 180);

function fakeLimits(limitMps: number | null = 35 * 0.44704): SpeedLimitClient {
  const sample: LimitSample = { limitMps, source: 'posted', matchConfidence: 0.95, parallelRoads: false };
  return {
    lookup: () => sample,
    lookupStored: async () => sample,
    startTrip: jest.fn(),
    prefetch: jest.fn(),
    resetTrip: jest.fn(),
    purgeExpired: async () => 0,
    stats: () => ({ memoryTiles: 0, requestsThisTrip: 0, pointLookupsThisTrip: 0, sqliteLoads: 0, truncatedTiles: 0 }),
  } as unknown as SpeedLimitClient;
}

/**
 * Records every decision and, like the real player, reads `stillWanted` as the item starts. While
 * `paused`, items wait (a sound still playing ahead of them) until `resume()`.
 */
function fakePlayer(): AlertPlayer & { delivered: AlertDecision[]; releases: string[]; paused: boolean; resume(): void } {
  const delivered: AlertDecision[] = [];
  const releases: string[] = [];
  const waiting: (() => void)[] = [];
  const start = (d: AlertDecision) => {
    if (!d.suppressed) d.stillWanted?.();
  };
  const self: AlertPlayer & { delivered: AlertDecision[]; releases: string[]; paused: boolean; resume(): void } = {
    delivered,
    releases,
    paused: false,
    resume() {
      self.paused = false;
      for (const go of waiting.splice(0)) go();
    },
    deliver(d) {
      delivered.push(d);
      if (!self.paused) {
        start(d);
        return Promise.resolve();
      }
      return new Promise<void>((resolve) =>
        waiting.push(() => {
          start(d);
          resolve();
        }),
      );
    },
    stopCurrent: async () => {},
    announce: async () => {},
    release: async (kind) => {
      releases.push(kind);
    },
  };
  return self;
}

function fakeDisplay(running = false): DriveDisplay & { log: string[]; states: DriveDisplayState[]; excesses: (number | null | undefined)[]; fronts: boolean[]; running: boolean } {
  const log: string[] = [];
  const states: DriveDisplayState[] = [];
  const excesses: (number | null | undefined)[] = [];
  const fronts: boolean[] = [];
  const d = {
    log,
    states,
    excesses,
    fronts,
    running,
    setFront: (f: boolean) => void fronts.push(f),
    start: (s: DriveDisplayState) => {
      states.push(s);
      log.push(`start ${s.speed}/${s.limit}${s.stopped ? ' stopped' : ''}`);
    },
    update: (s: DriveDisplayState, excess?: number | null) => {
      states.push(s);
      excesses.push(excess);
      log.push(`update ${s.speed}/${s.limit}`);
    },
    refresh: (s: DriveDisplayState) => {
      states.push(s);
      log.push(`refresh ${s.notDrivingAvailable ? 'hint' : 'nohint'} ${s.weatherKind ?? '-'}`);
    },
    end: () => log.push('end'),
    isRunning: async () => d.running,
  };
  return d;
}

/** A manual scheduler: timers fire only when the test says; each keeps its delay. */
function manualScheduler(): Scheduler & { fire(): number; delays(): number[] } {
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let n = 0;
  return {
    setTimeout(fn, ms) {
      timers.set((n += 1), { fn, ms });
      return n;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    fire() {
      const fns = [...timers.values()];
      timers.clear();
      fns.forEach((t) => t.fn());
      return fns.length;
    },
    delays: () => [...timers.values()].map((t) => t.ms),
  };
}

function fakeAppState(initial = 'active') {
  const fns = new Set<(s: string) => void>();
  const a = {
    currentState: initial as string | null,
    addEventListener: (_t: 'change', fn: (s: string) => void) => {
      fns.add(fn);
      return { remove: () => fns.delete(fn) };
    },
    set(next: string) {
      a.currentState = next;
      for (const fn of [...fns]) fn(next);
    },
  };
  return a;
}

let db: Db;
let clock: number;
let ids: number;

beforeEach(async () => {
  db = await createSqlJsDb();
  await migrate(db);
  await createSettingsRepo(db).set('device.lastUserId', 'user-1');
  clock = T0;
  ids = 0;
});

type Over = Partial<Parameters<typeof createDriveHost>[0]>;

function build(over: Over = {}) {
  const source = createFakeDriveSense({ platform: 'android', now: () => clock });
  source.setState({ location: 'whenInUse', motion: 'granted', lockSignal: 'reliable' });
  const player = fakePlayer();
  const display = fakeDisplay();
  const scheduler = manualScheduler();
  const appState = fakeAppState();
  const errors: string[] = [];
  const host = createDriveHost({
    db,
    source,
    limits: fakeLimits(),
    player,
    display,
    now: () => clock,
    tz: () => TZ,
    newId: () => uuid((ids += 1)),
    appVersion: '2.0.0',
    permissions: async () => ({ location: 'granted' }),
    scheduler,
    appState,
    weather: async () => null,
    spots: { readWatchSpots: async () => [] },
    onError: (e, ctx) => errors.push(`${ctx}: ${e instanceof Error ? e.message : String(e)}`),
    ...over,
  });
  return { host, source, player, display, scheduler, appState, errors };
}

type H = ReturnType<typeof build>;

/** Feed `list` rows through the fake, advancing the clock to each row. */
async function feed(h: Pick<H, 'host' | 'source'>, list: readonly FeatureRow[]): Promise<void> {
  h.source.loadTrace(list);
  for (const r of list) {
    clock = r.ts;
    h.source.step();
    await h.host.settled();
  }
}

/** Android: Start, then the rows; the wait confirms on the 16th row of driving (10 mph held 15 s). */
async function drive(h: H, list: readonly FeatureRow[]): Promise<void> {
  expect(await h.host.start()).toEqual({ ok: true, waiting: true });
  await feed(h, list);
}

const tripCount = async () => (await createTripsRepo(db).count());

describe('the Start card (Android: the capture at once; the drive records from the tap, waiting for driving speed)', () => {
  test('refuses before boot, without location, approximate only or Location Services off; else the drive records from the tap, waiting, with the capture on', async () => {
    const h = build();
    expect(await h.host.start()).toEqual({ ok: false, reason: 'error' });
    expect(h.source.calls).toEqual([]);
    for (const [perms, reason] of [
      [{ location: 'denied' }, 'permission'],
      [{ location: 'granted', services: false }, 'services'],
      // iPhone: Location Services off reports every app's location denied.
      [{ location: 'denied', services: false }, 'services'],
      [{ location: 'granted', precise: false }, 'precise'],
    ] as const) {
      const r = build({ permissions: async () => perms });
      await r.host.boot();
      expect(await r.host.start()).toEqual({ ok: false, reason });
      expect(r.source.calls).toEqual([]);
    }
    const ok = build();
    await ok.host.boot();
    expect(await ok.host.start()).toEqual({ ok: true, waiting: true });
    expect(ok.source.calls).toEqual(['startCapture:mounted']);
    expect(ok.host.snapshot()).toMatchObject({
      status: 'recording',
      clientTripId: uuid(1),
      origin: 'manual',
      startedAt: T0,
      waiting: { since: T0, phase: 'waiting', deadlineAt: T0 + WAIT_POPUP_MS },
      notDrivingAvailable: false,
    });
    expect(await createTripsRepo(db).get(uuid(1))).toMatchObject({ status: 'recording', origin: 'manual', started_at: T0, start_source: 'wake' });
    // The drive's notification (the Live Activity on iPhone) from the tap.
    expect(ok.display.log[0]).toMatch(/^start /);
    // A second swipe while waiting is a touch.
    clock = T0 + 10_000;
    expect(await ok.host.start()).toEqual({ ok: true, waiting: true });
    expect(ok.host.snapshot().waiting?.since).toBe(T0 + 10_000);
    await ok.host.stop({ endOpenTrip: true });
  });

  test('the sheet at 2:00, the countdown at 4:30, a touch waits a fresh 5 min (the still end held meanwhile), the unsaved end at 5:00: nothing kept, the capture off, no notice', async () => {
    const h = build();
    await h.host.boot();
    await h.host.start();
    expect(h.scheduler.delays()).toContain(WAIT_POPUP_MS);
    clock = T0 + WAIT_POPUP_MS;
    h.scheduler.fire();
    await h.host.settled();
    expect(h.host.snapshot().waiting).toMatchObject({ phase: 'popup', deadlineAt: T0 + WAIT_COUNTDOWN_MS });
    clock = T0 + WAIT_COUNTDOWN_MS;
    h.scheduler.fire();
    await h.host.settled();
    expect(h.host.snapshot().waiting).toMatchObject({ phase: 'countdown', deadlineAt: T0 + WAIT_TOTAL_MS });
    // A touch at 4:40, then parked past the engine's own 5 min still end (from the tap): the drive goes on.
    const touched = T0 + 280_000;
    clock = touched;
    h.host.touchWaiting();
    expect(h.host.snapshot().waiting).toMatchObject({ since: touched, phase: 'waiting' });
    await feed(h, rows(140, { t0: touched + 1000, speedMps: 0 }));
    h.scheduler.fire();
    await h.host.settled();
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', waiting: { since: touched, phase: 'popup' } });
    clock = touched + WAIT_TOTAL_MS;
    h.scheduler.fire();
    await h.host.settled();
    expect(h.host.snapshot()).toMatchObject({ waiting: null, status: 'idle', lastFinalized: { clientTripId: uuid(1), ok: true, dropped: 'no_movement' } });
    expect(h.source.calls).toEqual(['startCapture:mounted', 'stopCapture']);
    expect(await tripCount()).toBe(0);
    expect(await createQueueRepo(db).countByStatus('pending')).toBe(0);
    expect(await readDropNotice(db)).toBeNull();
  });

  test('Cancel (or End while waiting) ends the drive unsaved, saying nothing', async () => {
    const h = build();
    await h.host.boot();
    await h.host.start();
    expect(await h.host.end()).toBeNull();
    expect(h.host.snapshot()).toMatchObject({ waiting: null, status: 'idle', lastFinalized: { clientTripId: uuid(1), ok: true, dropped: 'no_gps' } });
    expect(h.source.calls.at(-1)).toBe('stopCapture');
    await h.host.start();
    await feed(h, rows(20, { t0: T0 + 1000, speedMps: 0 }));
    await h.host.cancelWaiting();
    expect(h.host.snapshot()).toMatchObject({ waiting: null, status: 'idle' });
    expect(await tripCount()).toBe(0);
    expect(await readDropNotice(db)).toBeNull();
  });

  test('parked, then pulling away: the wait ends on the second row at driving speed; the drive keeps every row from the tap and is kept', async () => {
    const h = build();
    await h.host.boot();
    await h.host.start();
    const parked = rows(30, { speedMps: 0 });
    const away = rows(60, { t0: T0 + 30_000, speedMps: 15 }).map((r, i) => ({ ...r, lng: START.lng + (i * 15) / M_PER_DEG_LNG }));
    await feed(h, parked);
    // The drive's own speed and limit from the first row (the sign the lock screen shows too).
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: uuid(1), lastRowTs: T0 + 29_000, limitMph: 35, waiting: { phase: 'waiting' } });
    expect(h.display.states.at(-1)).toMatchObject({ limit: 35 });
    await feed(h, away.slice(0, 1));
    expect(h.host.snapshot().waiting).not.toBeNull();
    await feed(h, away.slice(1, 2));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: uuid(1), origin: 'manual', startedAt: T0, waiting: null, notDrivingAvailable: true });
    await feed(h, away.slice(2));
    clock = T0 + 91_000;
    expect(await h.host.end()).toEqual({ clientTripId: uuid(1), dropped: null });
    expect(await createTripsRepo(db).get(uuid(1))).toMatchObject({ status: 'pending', origin: 'manual', start_source: 'wake', started_at: T0 });
    expect(h.host.snapshot().lastFinalized).toMatchObject({ clientTripId: uuid(1), ok: true, status: 'pending', dropped: null, durationS: expect.any(Number), miles: expect.any(Number) });
    await h.host.stop({ endOpenTrip: false });
  });

  test('in km the lock screen and the drive notification show the sign’s limit: one posted in km/h as posted (70 km/h travels as 43 mph, 69.2 km/h); the speed converted plainly', async () => {
    await createSettingsRepo(db).set(UNITS_KEY, 'km');
    const h = build({ limits: fakeLimits(43 * 0.44704) });
    await h.host.boot();
    await h.host.start();
    await feed(h, rows(5, { speedMps: 0 }));
    expect(h.host.snapshot()).toMatchObject({ limitMph: 43 });
    expect(h.display.states.at(-1)).toMatchObject({ unit: 'km/h', limit: 70 });
    // 15 m/s is 54.0 km/h.
    await feed(h, rows(3, { t0: T0 + 5_000, speedMps: 15 }).map((r, i) => ({ ...r, lng: START.lng + (i * 15) / M_PER_DEG_LNG })));
    expect(h.display.states.at(-1)).toMatchObject({ unit: 'km/h', speed: 54, limit: 70 });
    await h.host.stop({ endOpenTrip: true });
  });

  test('in miles the same limit is its whole mph', async () => {
    const h = build({ limits: fakeLimits(43 * 0.44704) });
    await h.host.boot();
    await h.host.start();
    await feed(h, rows(5, { speedMps: 0 }));
    expect(h.display.states.at(-1)).toMatchObject({ unit: 'mph', limit: 43 });
    await h.host.stop({ endOpenTrip: true });
  });

  test('the wait never counts toward its 2 min: 90 s parked, then 40 s and 0.3 mi of driving, is too short and not kept', async () => {
    const h = build();
    await h.host.boot();
    await h.host.start();
    await feed(h, rows(90, { t0: T0 + 1000, speedMps: 0 }));
    await feed(h, rows(40, { t0: T0 + 91_000, speedMps: 12 }));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', waiting: null, startedAt: T0 });
    clock = T0 + 131_000;
    expect(await h.host.end()).toEqual({ clientTripId: uuid(1), dropped: 'too_short' });
    expect(await tripCount()).toBe(0);
    expect(await createQueueRepo(db).countByStatus('pending')).toBe(0);
    expect(await readDropNotice(db)).toMatchObject({ clientTripId: uuid(1), reason: 'too_short', origin: 'manual' });
  });

  test('"Not driving?" is never offered while the drive waits and the wait spends none of its budget; at driving speed it is offered, counted from then', async () => {
    const h = build();
    await h.host.boot();
    await h.host.start();
    h.host.setHudVisible(true);
    expect(h.host.snapshot()).toMatchObject({ waiting: { phase: 'waiting' }, notDrivingAvailable: false });
    // 90 s parked with the driving screen showing.
    await feed(h, rows(90, { t0: T0 + 1000, speedMps: 0 }));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', waiting: { phase: 'waiting' }, notDrivingAvailable: false, notDrivingSpentMs: 0 });
    expect(await h.host.cancelDrive()).toBe(false);
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', waiting: { phase: 'waiting' } });
    expect(h.display.states.length).toBeGreaterThan(1);
    expect(h.display.states.every((st) => st.notDrivingAvailable !== true)).toBe(true);
    expect(await readBudget(db)).toBeNull();
    // Pulling away: the wait ends on the second row at driving speed, and the lock screen's hint comes at once.
    const away = rows(30, { t0: T0 + 91_000, speedMps: 15 });
    await feed(h, away.slice(0, 2));
    expect(h.host.snapshot()).toMatchObject({ waiting: null, notDrivingAvailable: true, notDrivingSpentMs: 0 });
    expect(h.display.log.at(-1)).toBe('refresh hint -');
    await feed(h, away.slice(2));
    expect(h.host.snapshot().notDrivingSpentMs).toBe(28_000);
    await h.host.stop({ endOpenTrip: true });
  });

  test('a Start-card drive under 0.5 mi and under 2 min is not kept: nothing stored or queued, and Home says it was too short', async () => {
    const h = build();
    await h.host.boot();
    await h.host.start();
    await feed(h, rows(30, { speedMps: 15 }).map((r, i) => ({ ...r, lng: START.lng + (i * 15) / M_PER_DEG_LNG })));
    expect(h.host.snapshot().waiting).toBeNull();
    clock = T0 + 31_000;
    expect(await h.host.end()).toEqual({ clientTripId: uuid(1), dropped: 'too_short' });
    expect(await tripCount()).toBe(0);
    expect(await createQueueRepo(db).countByStatus('pending')).toBe(0);
    expect(await readDropNotice(db)).toMatchObject({ clientTripId: uuid(1), reason: 'too_short', origin: 'manual' });
  });
});

/** Every state a host publishes, as (status, waiting) pairs. */
function recordStates(host: H['host']): { status: string; waiting: boolean }[] {
  const seen: { status: string; waiting: boolean }[] = [];
  host.subscribe((s) => seen.push({ status: s.status, waiting: s.waiting !== null }));
  return seen;
}

/** From the tap every state is the drive: waiting first, then (at driving speed) not; never idle. */
function onScreenFromTap(seen: readonly { status: string; waiting: boolean }[]): void {
  expect(seen.length).toBeGreaterThan(1);
  expect(seen.every((x) => x.status === 'recording')).toBe(true);
  expect(seen[0]).toEqual({ status: 'recording', waiting: true });
  expect(seen.at(-1)).toEqual({ status: 'recording', waiting: false });
}

describe('a Start-card drive is on screen from the tap', () => {
  test('Android: every state published from the tap is the drive, waiting until driving speed, never idle (a publish from elsewhere meanwhile too)', async () => {
    const h = build();
    await h.host.boot();
    const seen = recordStates(h.host);
    await h.host.start();
    h.appState.set('background');
    h.appState.set('active');
    await feed(h, rows(16, { speedMps: 15 }).map((r, i) => ({ ...r, lng: START.lng + (i * 15) / M_PER_DEG_LNG })));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', waiting: null });
    onScreenFromTap(seen);
    await h.host.stop({ endOpenTrip: true });
  });
});

describe('a drive', () => {
  test('rows publish, the display gets the drive start, the hint and how far over the limit; the end finalizes and queues the upload, due at once', async () => {
    const h = build();
    await h.host.boot();
    const published: number[] = [];
    h.host.subscribe((s) => published.push(s.lastRowTs ?? -1));
    await drive(h, rows(120, { speedMps: 25 }));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', lockedOut: true, origin: 'manual', speedingTier: 'severe' });
    const update = h.display.states.at(-1)!;
    expect(update).toMatchObject({ unit: 'mph', points: null, pointsDelta: null, speeding: true, notDrivingAvailable: true, weatherKind: null, weatherText: null });
    expect(update.speedTint).toBe(speedTintOf(h.host.snapshot().speedingRatio, h.host.snapshot().limitMph, false));
    expect(update.speedTint).toMatch(/^#[0-9A-F]{6}$/);
    // how far over the limit the halo's speed is goes along, for the limit's colour step; the drive time counts from the drive's start
    const snap = h.host.snapshot();
    expect(h.display.excesses.at(-1)).toBe(speedingExcess(snap.speedingRatio, snap.judgedLimitMph));
    expect(h.display.excesses.at(-1)).toBeGreaterThan(1);
    expect(update.startedAt).toBe(snap.startedAt);
    expect(typeof update.startedAt).toBe('number');
    expect(snap.speedMps).toBeCloseTo(25, 0);
    expect(h.display.log[0]).toMatch(/^start /);
    clock = T0 + 121_000;
    await h.host.end();
    expect(h.display.log.at(-1)).toBe('end');
    const trip = (await createTripsRepo(db).get(uuid(1)))!;
    expect(trip).toMatchObject({ status: 'pending', origin: 'manual', finalized_at: clock });
    const item = (await createQueueRepo(db).byKey(`trip:${uuid(1)}`))!;
    expect(item.next_attempt_at).toBe(clock);
    expect(h.source.calls.at(-1)).toBe('stopCapture');
    await h.host.stop({ endOpenTrip: false });
  });

  test('an unknown speed reaches the lock screen as none ("-"), never 0: at the start, and in the push-to-start state', async () => {
    const h = build();
    await h.host.boot();
    await drive(h, rows(16, { speedMps: 15 }).map((r, i) => ({ ...r, lng: START.lng + (i * 15) / M_PER_DEG_LNG })));
    // The drive opened before its first row reached the engine: no speed yet.
    const first = h.display.states[0]!;
    expect(h.display.log[0]).toMatch(/^start /);
    expect(first.speed).toBeNull();
    expect(h.display.states.some((s) => s.speed !== null && s.speed > 0)).toBe(true);
    await h.host.stop({ endOpenTrip: true });
  });

  test('alerts play only with RoadWise in front: behind, every decision is suppressed, and lastAlert still shows', async () => {
    const h = build();
    await h.host.boot();
    await drive(h, rows(40, { speedMps: 25 }));
    const front = h.player.delivered.filter((d) => d.kind === 'speeding');
    expect(front.length).toBeGreaterThan(0);
    expect(front.every((d) => d.suppressed !== true)).toBe(true);
    h.appState.set('background');
    const before = h.player.delivered.length;
    await feed(h, rows(30, { t0: T0 + 40_000, speedMps: 25 }));
    const behind = h.player.delivered.slice(before);
    expect(behind.length).toBeGreaterThan(0);
    expect(behind.every((d) => d.suppressed === true)).toBe(true);
    expect(h.host.snapshot().lastAlert).toMatchObject({ type: 'speeding' });
    await h.host.stop({ endOpenTrip: true });
  });

  test('an alert raised in front but still queued when RoadWise goes behind is no longer wanted: it is dropped unplayed', async () => {
    const h = build();
    await h.host.boot();
    await drive(h, rows(40, { speedMps: 25 }));
    const latest = h.player.delivered.filter((d) => d.kind === 'speeding').at(-1)!;
    expect(latest.suppressed).toBeUndefined();
    expect(latest.stillWanted!()).toBe(true);
    h.appState.set('background');
    expect(latest.stillWanted!()).toBe(false);
    h.appState.set('inactive');
    expect(latest.stillWanted!()).toBe(false);
    h.appState.set('active');
    expect(latest.stillWanted!()).toBe(true);
    // A hard brake (0.40 g, the GPS 2 m/s slower over the second) the same way.
    await feed(h, rows(3, { t0: T0 + 40_000, speedMps: 15, over: (i) => (i === 0 ? { speed: 13, aLonMin: -0.4 } : {}) }));
    const brake = h.player.delivered.find((d) => d.kind === 'hard_brake')!;
    expect(brake.suppressed).toBeUndefined();
    expect(brake.stillWanted!()).toBe(true);
    h.appState.set('background');
    expect(brake.stillWanted!()).toBe(false);
    await h.host.stop({ endOpenTrip: true });
  });

  test('the automatic end after 5 min still: the one timer covers rows that stop coming', async () => {
    const h = build();
    await h.host.boot();
    await drive(h, rows(60, { speedMps: 15 }));
    clock = T0 + 60_000 + IDLE_END_S * 1000 + 2000;
    h.scheduler.fire();
    await h.host.untilIdle();
    expect(h.host.snapshot().lastFinalized).toMatchObject({ clientTripId: uuid(1), ok: true, endCause: 'stopped' });
    await h.host.stop({ endOpenTrip: false });
  });

  test('a finalize that fails: end() rejects, and the next end() finalizes it from memory', async () => {
    let failWrites = false;
    const failing: Db = {
      ...db,
      transaction: ((fn: never) => (failWrites ? Promise.reject(new Error('disk full')) : db.transaction(fn))) as Db['transaction'],
    } as Db;
    const h = build({ db: failing });
    await h.host.boot();
    await drive(h, rows(60, { speedMps: 15 }));
    failWrites = true;
    clock = T0 + 61_000;
    await expect(h.host.end()).rejects.toBeInstanceOf(DriveEndFailedError);
    failWrites = false;
    expect(await h.host.end()).toEqual({ clientTripId: uuid(1), dropped: null });
    expect((await createTripsRepo(db).get(uuid(1)))?.status).toBe('pending');
    expect(await h.host.end()).toBeNull();
    await h.host.stop({ endOpenTrip: false });
  });

  test('a drive that never moved (an adopted one) is dropped with Home’s notice; the next confirmed drive clears the notice', async () => {
    const still = rows(30, { speedMps: 0 });
    const session = createSession({ clientTripId: uuid(9), startedAt: T0, origin: 'manual' });
    for (const r of still) appendRow(session, r, { unsafe: false, limitUsable: false, platform: 'ios' });
    session.pending = [];
    await createTripsRepo(db).insert({ client_trip_id: uuid(9), started_at: T0, tz: TZ, status: 'recording' }, T0);
    const h = build();
    h.source.setState({ capturing: true });
    await h.host.boot({ adopt: { session, detectors: createDetectors(() => 'x') } });
    clock = T0 + 31_000;
    expect(await h.host.end()).toEqual({ clientTripId: uuid(9), dropped: 'no_movement' });
    expect(h.host.snapshot().lastFinalized).toMatchObject({ ok: true, dropped: 'no_movement', durationS: null, miles: null });
    expect(await readDropNotice(db)).not.toBeNull();
    clock = T0 + 100_000;
    await drive(h, rows(20, { t0: T0 + 100_000, speedMps: 15 }));
    expect(await readDropNotice(db)).toBeNull();
    await h.host.stop({ endOpenTrip: true });
  });

  test('the Android notification’s End drive ends the drive at the tap; one from before the drive is ignored', async () => {
    const h = build();
    await h.host.boot();
    await drive(h, rows(60, { speedMps: 15 }));
    h.source.emit('notificationAction', { action: 'endDrive', ts: T0 - 1000 });
    await h.host.settled();
    expect(h.host.snapshot().status).toBe('recording');
    clock = T0 + 61_000;
    h.source.emit('notificationAction', { action: 'endDrive', ts: clock });
    await h.host.untilIdle();
    expect(h.host.snapshot().lastFinalized).toMatchObject({ ok: true, endCause: 'manual' });
    await h.host.stop({ endOpenTrip: false });
  });

  test('the Android notification’s End drive while a Start-card drive still waits is its Cancel: ended unsaved, Home says nothing', async () => {
    const h = build();
    await h.host.boot();
    await h.host.start();
    await feed(h, rows(30, { t0: T0 + 1000, speedMps: 0 }));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', waiting: { phase: 'waiting' } });
    h.source.emit('notificationAction', { action: 'endDrive', ts: clock });
    await h.host.untilIdle();
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', waiting: null, lastFinalized: { ok: true, dropped: 'no_movement' } });
    expect(await tripCount()).toBe(0);
    expect(await readDropNotice(db)).toBeNull();
    expect(h.source.calls.at(-1)).toBe('stopCapture');
  });

  test('every native row first pumps the timers; a throwing pump is reported and the row still counts', async () => {
    let pumped = 0;
    const h = build({
      pump: () => {
        pumped += 1;
        if (pumped === 2) throw new Error('boom');
      },
    });
    await h.host.boot();
    await drive(h, rows(20, { speedMps: 15 }));
    expect(pumped).toBe(20);
    expect(h.errors.some((e) => e.startsWith('timers'))).toBe(true);
    expect(h.host.snapshot().lastRowTs).toBe(T0 + 19_000);
    await h.host.stop({ endOpenTrip: true });
  });

  test('boot adopts a rebuilt drive and keeps recording it (its budget comes back by trip id); a sign-out ends it', async () => {
    // 0.56 mi: long enough to keep (a Start-card drive under 0.5 mi and 2 min is not).
    const session = createSession({ clientTripId: uuid(9), startedAt: T0, origin: 'manual' });
    for (const r of rows(60, { speedMps: 15 })) appendRow(session, r, { unsafe: false, limitUsable: false, platform: 'ios' });
    session.pending = [];
    await createTripsRepo(db).insert({ client_trip_id: uuid(9), started_at: T0, tz: TZ, status: 'recording' }, T0);
    await createSamplesRepo(db).appendMany(uuid(9), rows(60, { speedMps: 15 }).map((r) => ({ ts: r.ts, row: r })));
    await createSettingsRepo(db).set(NOT_DRIVING_KEY, { clientTripId: uuid(9), spentMs: NOT_DRIVING_BUDGET_MS, expired: true, updatedAt: T0 });
    const h = build();
    h.source.setState({ capturing: true });
    await h.host.boot({ adopt: { session, detectors: createDetectors(() => 'x') } });
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: uuid(9), notDrivingAvailable: false });
    // Android: nothing new reaches native at an adopt.
    expect(h.source.calls).toEqual([]);
    clock = T0 + 70_000;
    await h.host.suspendForSignOut();
    expect(h.host.snapshot().status).toBe('idle');
    expect((await createTripsRepo(db).get(uuid(9)))?.status).toBe('pending');
  });
});

// iOS: the native detector as a fake beside the fake capture. `platform: 'android'`: the same pair
// on an Android detector build (the host told it runs on Android).
function buildIos(over: Over = {}, opts: { appState?: string; platform?: 'ios' | 'android'; carLinkAvailable?: boolean } = {}) {
  const source = createFakeDriveSense({ platform: opts.platform ?? 'ios', now: () => clock });
  // Native journals every row and emits it live; `lossy` drops the live copy (a row JS missed).
  const link = { lossy: false };
  const detect = createFakeDriveDetect({
    now: () => clock,
    platform: opts.platform ?? 'ios',
    ...(opts.carLinkAvailable !== undefined ? { carLinkAvailable: opts.carLinkAvailable } : {}),
    sense: { emit: (e, p) => (link.lossy ? undefined : source.emit(e, p as never)) },
  });
  // A JS end reaches native through stopCapture (two fakes, one phone).
  const stop = source.stopCapture.bind(source);
  source.stopCapture = async (end) => {
    await stop(end);
    detect.jsStop(end?.drivingEndedAt ?? clock);
  };
  const h = build({ source, detect: detect as DriveDetectApi, ...(opts.platform ? { platform: opts.platform } : {}), ...over });
  if (opts.appState) h.appState.set(opts.appState);
  return { ...h, source, detect, link };
}
type I = ReturnType<typeof buildIos>;
const journalRows = (list: readonly FeatureRow[]) => list.map((r) => ({ ...r }) as Record<string, unknown>);
const NATIVE = '11111111-1111-4111-8111-111111111111';

/** Native confirms a drive with these rows from its traced start; the host takes it in. */
/** Live journal rows, each reaching JS `lagMs` after its own time. */
async function feedIos(h: I, list: readonly FeatureRow[], lagMs = 0): Promise<void> {
  for (const r of list) {
    clock = r.ts + lagMs;
    h.detect.emitRows(journalRows([r]));
    await h.host.settled();
  }
}

async function confirm(h: I, list: readonly FeatureRow[], extra: Partial<Parameters<I['detect']['confirm']>[0]> = {}) {
  clock = list.at(-1)!.ts + 1000;
  h.detect.confirm({ driveId: NATIVE, startedAt: list[0]!.ts, startSource: 'trace', startLat: list[0]!.lat, startLng: list[0]!.lng, rows: journalRows(list), ...extra });
  await new Promise((r) => setTimeout(r, 0));
  await h.host.settled();
}

describe('a phone pickup (phone plan P4)', () => {
  /** Row `i`'s second of the phone in the hand, held to be looked at, its screen on. */
  const handled = (i: number) => ({ ...inHand(i), screenOn: true });
  /** 40 s of driving (the wait confirms on the 16th row; the rest are live), then `n` rows from T0 + 40 s, handled from `from` to `to`. */
  const pickupRows = (n: number, from = 0, to = n, t0 = T0 + 40_000) => rows(n, { t0, speedMps: 15, over: (i) => (i >= from && i < to ? handled(i) : {}) });
  const phoneDecisions = (h: H) => h.player.delivered.filter((d) => d.kind === 'phone_pickup');

  test('with the driving screen showing (focused, RoadWise active) the pickup plays: the urgent tone, "Phone down", the haptic, shown and shaken; at 15 s in hand a repeat, tone and haptic only', async () => {
    const h = build({ voiceEnabled: () => true });
    await h.host.boot();
    h.host.setHudVisible(true);
    await drive(h, rows(40, { speedMps: 15 }));
    await feed(h, pickupRows(30, 0, 20));
    const [first, repeat, ...more] = phoneDecisions(h);
    expect(more).toEqual([]);
    expect(first).toMatchObject({ kind: 'phone_pickup', level: 3, voice: 'Phone down', intensity: 4, ts: T0 + 42_000 });
    expect(first!.suppressed).toBeUndefined();
    expect(repeat).toMatchObject({ kind: 'phone_pickup', level: 3, intensity: 4, ts: T0 + 54_000 });
    expect(repeat!.voice).toBeUndefined();
    expect(repeat!.suppressed).toBeUndefined();
    expect(h.host.snapshot().lastAlert).toMatchObject({ type: 'phone_pickup', tier: 'moderate', at: T0 + 42_000 });
    expect(h.host.snapshot().lastShake).toMatchObject({ at: T0 + 42_000, tier: 'moderate' });
    const id = h.host.snapshot().clientTripId!;
    await h.host.end();
    const pickups = (await createEventsRepo(db).listByTrip(id)).filter((e) => e.type === 'phone_pickup');
    expect(pickups).toEqual([expect.objectContaining({ started_at: T0 + 40_000, duration_s: 20, tier: 'severe' })]);
    expect((await createTripsRepo(db).get(id))!.phone_s).toBeGreaterThan(0);
  });

  test('a pickup alert still queued once the driving screen is gone (another screen, or RoadWise behind) is dropped unplayed', async () => {
    const h = build({ voiceEnabled: () => true });
    await h.host.boot();
    h.host.setHudVisible(true);
    await drive(h, rows(40, { speedMps: 15 }));
    await feed(h, pickupRows(20, 0, 5));
    const [first] = phoneDecisions(h);
    expect(first!.suppressed).toBeUndefined();
    expect(first!.stillWanted!()).toBe(true);
    h.host.setHudVisible(false);
    expect(first!.stillWanted!()).toBe(false);
    h.host.setHudVisible(true);
    h.appState.set('background');
    expect(first!.stillWanted!()).toBe(false);
    h.appState.set('active');
    expect(first!.stillWanted!()).toBe(true);
    await h.host.stop({ endOpenTrip: true });
  });

  test('RoadWise in front on another screen: nothing plays; the pickup still counts', async () => {
    const h = build();
    await h.host.boot();
    await drive(h, rows(40, { speedMps: 15 }));
    await feed(h, pickupRows(30, 0, 20));
    expect(phoneDecisions(h).length).toBe(2);
    expect(phoneDecisions(h).every((d) => d.suppressed === true)).toBe(true);
    // The other alerts keep their own rule: in front, they play.
    await feed(h, rows(30, { t0: T0 + 70_000, speedMps: 25 }));
    expect(h.player.delivered.filter((d) => d.kind === 'speeding').every((d) => d.suppressed !== true)).toBe(true);
    const id = h.host.snapshot().clientTripId!;
    await h.host.end();
    expect((await createEventsRepo(db).listByTrip(id)).map((e) => e.type)).toContain('phone_pickup');
  });

  test('on the driving screen a pickup alerts; behind, the next one is silent and never shown; back on the driving screen, the one after alerts again', async () => {
    const h = build({ voiceEnabled: () => true });
    await h.host.boot();
    h.host.setHudVisible(true);
    await drive(h, rows(40, { speedMps: 15 }));
    await feed(h, pickupRows(20, 0, 5));
    h.appState.set('background');
    // Driving on between the pickups, so every row follows the one before.
    await feed(h, rows(40, { t0: T0 + 60_000, speedMps: 15 }));
    await feed(h, pickupRows(20, 0, 5, T0 + 100_000));
    h.appState.set('active');
    expect(h.host.snapshot().lastAlert).toMatchObject({ type: 'phone_pickup', at: T0 + 42_000 });
    expect(h.host.snapshot().lastShake).toMatchObject({ at: T0 + 42_000 });
    await feed(h, rows(20, { t0: T0 + 120_000, speedMps: 15 }));
    await feed(h, pickupRows(20, 0, 5, T0 + 140_000));
    const [front, behind, again, ...more] = phoneDecisions(h);
    expect(more).toEqual([]);
    expect(front).toMatchObject({ ts: T0 + 42_000, voice: 'Phone down', intensity: 4 });
    expect(front!.suppressed).toBeUndefined();
    expect(behind).toMatchObject({ ts: T0 + 102_000, suppressed: true });
    expect(again).toMatchObject({ ts: T0 + 142_000, voice: 'Phone down', intensity: 4 });
    expect(again!.suppressed).toBeUndefined();
    expect(h.host.snapshot().lastAlert).toMatchObject({ type: 'phone_pickup', at: T0 + 142_000 });
    expect(h.host.snapshot().lastShake).toMatchObject({ at: T0 + 142_000 });
    const id = h.host.snapshot().clientTripId!;
    await h.host.end();
    const pickups = (await createEventsRepo(db).listByTrip(id)).filter((e) => e.type === 'phone_pickup');
    expect(pickups.map((e) => e.started_at)).toEqual([T0 + 40_000, T0 + 100_000, T0 + 140_000]);
  });

  test('RoadWise behind or locked: nothing plays and nothing is posted, and every pickup is still recorded with its time in hand', async () => {
    const h = build();
    await h.host.boot();
    h.host.setHudVisible(true);
    await drive(h, rows(40, { speedMps: 15 }));
    h.appState.set('background');
    await feed(h, pickupRows(60, 0, 20));
    // A second pickup after a put-down (11 s and more without a use row).
    await feed(h, pickupRows(20, 0, 5, T0 + 100_000));
    // Inactive (a call screen, the notification shade) counts as behind too.
    h.appState.set('inactive');
    await feed(h, pickupRows(20, 0, 5, T0 + 120_000));
    expect(phoneDecisions(h).length).toBe(4);
    expect(phoneDecisions(h).every((d) => d.suppressed === true)).toBe(true);
    const id = h.host.snapshot().clientTripId!;
    await h.host.end();
    const pickups = (await createEventsRepo(db).listByTrip(id)).filter((e) => e.type === 'phone_pickup');
    expect(pickups.map((e) => e.started_at)).toEqual([T0 + 40_000, T0 + 100_000, T0 + 120_000]);
    expect(pickups[0]).toMatchObject({ duration_s: 20, tier: 'severe' });
    expect((await createTripsRepo(db).get(id))!.phone_s).toBeGreaterThan(0);
  });

  test('with the driving screen showing, a pickup confirmed on a replayed row (a journal drained) plays nothing; a live one plays', async () => {
    const h = buildIos({ voiceEnabled: () => true });
    await h.host.boot();
    h.host.setHudVisible(true);
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    // At rest for 11 rows (the phone's resting tilt), then handled from the 12th row to the 19th: the pickup confirms (and is put down) in the journal.
    await confirm(h, rows(40, { speedMps: 15, over: (i) => (i >= 11 && i < 19 ? handled(i) : {}) }));
    const [replayed, ...rest] = phoneDecisions(h);
    expect(rest).toEqual([]);
    expect(replayed!.ts).toBeLessThan(T0 + 15_000);
    expect(replayed!.suppressed).toBe(true);
    // Nor is it shown or shaken: the driving screen never flashes or shakes for old news.
    expect(h.host.snapshot()).toMatchObject({ lastAlert: null, lastShake: null });
    // Picked up again on live rows: it plays, shows and shakes.
    await feedIos(h, pickupRows(30, 0, 5));
    const live = phoneDecisions(h).slice(1);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ ts: T0 + 42_000, voice: 'Phone down' });
    expect(live[0]!.suppressed).toBeUndefined();
    expect(h.host.snapshot()).toMatchObject({ lastAlert: { type: 'phone_pickup', at: T0 + 42_000 }, lastShake: { at: T0 + 42_000 } });
    const id = h.host.snapshot().clientTripId!;
    await h.host.end();
    // Both still count.
    expect((await createEventsRepo(db).listByTrip(id)).filter((e) => e.type === 'phone_pickup')).toHaveLength(2);
  });

  test('a handled phone during a call is never a pickup, on iPhone and Android alike', async () => {
    for (const [platform, count] of [
      ['ios', 0],
      ['android', 0],
    ] as const) {
      // Each drive taps Start at T0, as its rows begin.
      clock = T0;
      const h = build({ platform });
      await h.host.boot();
      await drive(h, rows(40, { speedMps: 15 }));
      await feed(h, rows(30, { t0: T0 + 40_000, speedMps: 15, over: (i) => (i < 20 ? { ...handled(i), call: 'live' as const } : {}) }));
      const id = h.host.snapshot().clientTripId!;
      await h.host.end();
      expect((await createEventsRepo(db).listByTrip(id)).filter((e) => e.type === 'phone_pickup')).toHaveLength(count);
    }
  });
});

describe('"Not driving?"', () => {
  test('the budget counts only with the driving screen focused and RoadWise active, on the row clock; spent, it is gone and the row says so', async () => {
    const h = build();
    await h.host.boot();
    await drive(h, rows(20, { speedMps: 15 }));
    // Not focused: nothing counts.
    await feed(h, rows(30, { t0: T0 + 20_000, speedMps: 15 }));
    expect(h.host.snapshot().notDrivingSpentMs).toBe(0);
    h.host.setHudVisible(true);
    await feed(h, rows(60, { t0: T0 + 50_000, speedMps: 15 }));
    expect(h.host.snapshot().notDrivingSpentMs).toBe(60_000);
    // Behind: nothing counts.
    h.appState.set('background');
    await feed(h, rows(30, { t0: T0 + 110_000, speedMps: 15 }));
    expect(h.host.snapshot().notDrivingSpentMs).toBe(60_000);
    h.appState.set('active');
    expect((await readBudget(db))?.spentMs).toBe(60_000);
    await feed(h, rows(70, { t0: T0 + 140_000, speedMps: 15 }));
    const s = h.host.snapshot();
    expect(s).toMatchObject({ notDrivingAvailable: false, notDrivingSpentMs: NOT_DRIVING_BUDGET_MS });
    await h.host.settled();
    expect((await createTripsRepo(db).get(uuid(1)))?.not_driving_expired).toBe(1);
    expect(h.display.log).toContain('refresh nohint -');
    expect(await h.host.cancelDrive()).toBe(false);
    clock = T0 + 211_000;
    await h.host.end();
    expect((await createQueueRepo(db).byKey(`trip:${uuid(1)}`))?.payload_json).toContain('"notDrivingExpired":true');
    await h.host.stop({ endOpenTrip: false });
  });

  test('cancels the drive: the trip, its samples and events go, only its passenger ride is queued (the id and the day); the capture stops', async () => {
    const h = build();
    await h.host.boot();
    await drive(h, rows(60, { speedMps: 25 }));
    expect(await createSamplesRepo(db).count(uuid(1))).toBeGreaterThan(0);
    expect(await h.host.cancelDrive()).toBe(true);
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', lastFinalized: { clientTripId: uuid(1), ok: true, dropped: 'cancelled', status: null } });
    expect(await createTripsRepo(db).get(uuid(1))).toBeNull();
    expect(await createSamplesRepo(db).count(uuid(1))).toBe(0);
    expect(await createEventsRepo(db).listByTrip(uuid(1))).toEqual([]);
    expect(await createQueueRepo(db).countByStatus('pending')).toBe(1);
    const ride = await createQueueRepo(db).byKey(`passenger:${uuid(1)}`);
    expect(ride).toMatchObject({ kind: 'passenger-ride', status: 'pending' });
    expect(JSON.parse(ride!.payload_json)).toEqual({ clientTripId: uuid(1), localDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(await readDropNotice(db)).toBeNull();
    expect(h.source.calls.at(-1)).toBe('stopCapture');
    expect(h.display.log.at(-1)).toBe('end');
    expect(await createSettingsRepo(db).get(CANCEL_KEY)).toBeNull();
    // Nothing to cancel any more.
    expect(await h.host.cancelDrive()).toBe(false);
  });

  test('Android: a trip that cannot be deleted still stops the capture; the marker stays for the next launch', async () => {
    let failWrites = false;
    const failing: Db = {
      ...db,
      transaction: ((fn: never) => (failWrites ? Promise.reject(new Error('disk full')) : db.transaction(fn))) as Db['transaction'],
    } as Db;
    const h = build({ db: failing });
    await h.host.boot();
    await drive(h, rows(60, { speedMps: 25 }));
    failWrites = true;
    expect(await h.host.cancelDrive()).toBe(true);
    expect(h.source.calls.at(-1)).toBe('stopCapture');
    expect(h.host.snapshot().status).toBe('idle');
    expect(await createSettingsRepo(db).get(CANCEL_KEY)).toEqual({ clientTripId: uuid(1), driveId: null, localDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(await createQueueRepo(db).byKey(`passenger:${uuid(1)}`)).toBeNull();
    failWrites = false;
    expect(await finishPendingCancel(db, null)).toBe(uuid(1));
    expect(await createTripsRepo(db).get(uuid(1))).toBeNull();
    // The launch queues the passenger ride the failed cancel could not.
    expect(await createQueueRepo(db).byKey(`passenger:${uuid(1)}`)).toMatchObject({ kind: 'passenger-ride' });
  });
});

describe('every drive is a drive of its own', () => {
  test('stopped 6 min and on again 100 m on, 30 s after the end: a new trip; the one before stays as it ended, its upload due at once', async () => {
    const h = build();
    await h.host.boot();
    const first = rows(120, { speedMps: 15 });
    await drive(h, first);
    // Parked: the still end at 5 min.
    const end = first.at(-1)!;
    const parked = rows(301, { t0: T0 + 120_000, speedMps: 0 }).map((r) => ({ ...r, lng: end.lng }));
    await feed(h, parked);
    await h.host.untilIdle();
    const before = (await createTripsRepo(db).get(uuid(1)))!;
    expect(before.status).toBe('pending');
    const upload = (await createQueueRepo(db).byKey(`trip:${uuid(1)}`))!;
    expect(upload.next_attempt_at).toBe(before.finalized_at);
    // A new Start 30 s later, 100 m on: confirmed, it is a trip of its own.
    const t1 = T0 + 451_000;
    clock = t1;
    const again = rows(60, { t0: t1, speedMps: 15 }).map((r, i) => ({ ...r, lat: START.lat, lng: before.end_lng! + (100 + i * 15) / M_PER_DEG_LNG }));
    await drive(h, again);
    const second = h.host.snapshot().clientTripId!;
    expect(second).not.toBe(uuid(1));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: second });
    expect(await createTripsRepo(db).get(uuid(1))).toMatchObject({ status: 'pending', ended_at: before.ended_at });
    expect(await createQueueRepo(db).byKey(`trip:${uuid(1)}`)).toMatchObject({ id: upload.id, next_attempt_at: upload.next_attempt_at });
    clock = t1 + 61_000;
    await h.host.end();
    expect(await tripCount()).toBe(2);
    expect(await createTripsRepo(db).get(second)).toMatchObject({ status: 'pending', started_at: t1 });
    await h.host.stop({ endOpenTrip: false });
  });
});

describe('the place arrival', () => {
  const drove = rows(120, { speedMps: 15 });
  const end = drove.at(-1)!;
  const parkedFrom = T0 + 120_000;
  const parked = (n: number) => rows(n, { t0: parkedFrom, speedMps: 0 }).map((r) => ({ ...r, lng: end.lng }));
  /** A high-confidence walking report whose walk began at `since`, as native sends it. */
  const walk = async (h: H, since: number) => {
    h.source.emit('activity', { type: 'walking', confidence: 'high', ts: since } as never);
    await h.host.settled();
  };
  const savePlace = () => createSettingsRepo(db).set(PLACES_KEY, [{ id: 'home', kind: 'home', name: 'Home', address: '1 Main St', area: '', lat: end.lat, lng: end.lng }]);

  test('5 s into a walk at a saved place: arrival is published as the drive starts to save and stays after; the next drive clears it', async () => {
    await savePlace();
    const h = build();
    await h.host.boot();
    const seen: { status: string; arrival: unknown }[] = [];
    h.host.subscribe((s) => seen.push({ status: s.status, arrival: s.arrival }));
    await drive(h, drove);
    expect(h.host.snapshot().arrival).toBeNull();
    const stand = parked(20);
    await feed(h, stand.slice(0, 10));
    // Stopped at the place alone, the drive goes on.
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', arriveAt: null });
    await walk(h, parkedFrom + 8_000);
    await feed(h, stand.slice(10, 13));
    await h.host.untilIdle();
    const arrival = { clientTripId: uuid(1), kind: 'home', name: 'Home' };
    expect(seen.find((s) => s.arrival !== null)).toEqual({ status: 'finalizing', arrival });
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', arrival, lastFinalized: { clientTripId: uuid(1), ok: true, dropped: null, endCause: 'walking' } });
    expect((await createTripsRepo(db).get(uuid(1)))!.ended_at).toBe(T0 + 120_000);
    const t1 = parkedFrom + 60_000;
    clock = t1;
    await drive(h, rows(20, { t0: t1, speedMps: 15 }));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', arrival: null });
    await h.host.stop({ endOpenTrip: false });
  });

  test('the timer is armed for the arrival, so it ends on time when rows stop coming', async () => {
    await savePlace();
    const h = build();
    await h.host.boot();
    await drive(h, drove);
    await feed(h, parked(3));
    await walk(h, parkedFrom + 1_000);
    expect(h.host.snapshot().arriveAt).toBe(parkedFrom + 6_000);
    // Armed at the walk for the arrival plus the ticker's 1 s slack (the 5 min end's timer replaced).
    expect(h.scheduler.delays()).toEqual([parkedFrom + 7_000 - clock]);
    clock = parkedFrom + 7_000;
    h.scheduler.fire();
    await h.host.untilIdle();
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', arrival: { clientTripId: uuid(1), kind: 'home' }, lastFinalized: { ok: true, endCause: 'walking' } });
    await h.host.stop({ endOpenTrip: false });
  });

  test('with no saved places a stop is only the 5 min still end', async () => {
    const h = build();
    await h.host.boot();
    await drive(h, drove);
    await feed(h, parked(30));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', arrival: null, arriveAt: null });
    await h.host.stop({ endOpenTrip: false });
  });
});

describe('the weather at the car', () => {
  const rain: DangerAlert = { kind: 'heavy_rain', gustMph: null, visibilityM: null };
  const blizzard: DangerAlert = { kind: 'blizzard', gustMph: 50, visibilityM: 100 };

  test('reaches the state and the lock screen at once; dismissed it stays hidden (a more severe kind shows again); the end clears it', async () => {
    const answers: (DangerAlert | null)[] = [rain, blizzard];
    const h = build({ weather: async () => answers.shift() ?? null });
    await h.host.boot();
    await drive(h, rows(20, { speedMps: 15 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(h.host.snapshot()).toMatchObject({ weather: { kind: 'heavy_rain', text: 'Heavy rain' }, weatherAlert: rain });
    expect(h.display.log).toContain('refresh hint heavy_rain');
    h.host.dismissWeather();
    expect(h.host.snapshot()).toMatchObject({ weather: null, weatherAlert: null });
    expect(h.display.log.at(-1)).toBe('refresh hint -');
    // 15 min later the next check finds a blizzard: more severe, it shows again.
    await feed(h, rows(2, { t0: T0 + 20_000 + 15 * 60_000, speedMps: 15 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(h.host.snapshot().weather).toEqual({ kind: 'blizzard', text: 'Blizzard' });
    await h.host.end();
    expect(h.host.snapshot().weather).toBeNull();
    await h.host.stop({ endOpenTrip: false });
  });

  /** A reading whose conditions now carry this WMO code (and freezing air for the freezing codes). */
  const reading = (code: number): WeatherReading => ({
    samples: [{ time: 0, code, tempC: code === 66 ? -2 : 8, rainMmH: 0, precipMmH: 0, snowCmH: 0, windMph: 5, gustMph: 8, visibilityM: 16000, isDay: true }],
    recentRainMm: 0,
    recentSnowCm: 0,
  });

  test('one reading feeds the alert and the drive weather; the worst word is written to the trip row as it worsens, then stored and uploaded', async () => {
    const answers = [reading(61), reading(3), reading(71)];
    const h = build({ weatherReading: async () => answers.shift() ?? null });
    await h.host.boot();
    await drive(h, rows(20, { speedMps: 15 }));
    await new Promise((r) => setTimeout(r, 0));
    await h.host.settled();
    const id = h.host.snapshot().clientTripId!;
    expect((await createTripsRepo(db).get(id))?.weather).toBe('rain');
    // A clear reading 15 min on never makes it milder.
    await feed(h, rows(2, { t0: T0 + 20_000 + 15 * 60_000, speedMps: 15 }));
    await new Promise((r) => setTimeout(r, 0));
    await h.host.settled();
    expect((await createTripsRepo(db).get(id))?.weather).toBe('rain');
    // Snow 15 min after that: worse, written at once.
    await feed(h, rows(2, { t0: T0 + 20_000 + 30 * 60_000, speedMps: 15 }));
    await new Promise((r) => setTimeout(r, 0));
    await h.host.settled();
    expect((await createTripsRepo(db).get(id))?.weather).toBe('snow');
    await h.host.end();
    expect((await createTripsRepo(db).get(id))?.weather).toBe('snow');
    expect(JSON.parse((await createQueueRepo(db).byKey(`trip:${id}`))!.payload_json)).toMatchObject({ weather: 'snow' });
    await h.host.stop({ endOpenTrip: false });
  });

  test('the tag is frozen at the end: a check still out then changes neither the trip row nor the upload', async () => {
    let late: (r: WeatherReading) => void = () => {};
    const answers: (() => Promise<WeatherReading | null>)[] = [async () => reading(61), () => new Promise<WeatherReading>((r) => (late = r))];
    const dashcam: DriveHostDashcam = {
      row: () => {},
      adopt: async () => {},
      // The end waits on the dashcam (≤ 3 s): the snow check answers meanwhile.
      beforeFinalize: async () => {
        late(reading(71));
        await new Promise((r) => setTimeout(r, 0));
      },
    };
    const h = build({ weatherReading: () => (answers.shift() ?? (async () => null))(), dashcam });
    await h.host.boot();
    await drive(h, rows(20, { speedMps: 15 }));
    await new Promise((r) => setTimeout(r, 0));
    await h.host.settled();
    const id = h.host.snapshot().clientTripId!;
    expect((await createTripsRepo(db).get(id))?.weather).toBe('rain');
    // 15 min on a check goes out, still unanswered when the drive ends.
    await feed(h, rows(2, { t0: T0 + 20_000 + 15 * 60_000, speedMps: 15 }));
    await h.host.end();
    await new Promise((r) => setTimeout(r, 0));
    await h.host.settled();
    expect((await createTripsRepo(db).get(id))?.weather).toBe('rain');
    expect(JSON.parse((await createQueueRepo(db).byKey(`trip:${id}`))!.payload_json)).toMatchObject({ weather: 'rain' });
    await h.host.stop({ endOpenTrip: false });
  });

  test('a drive taken up after a relaunch keeps the weather its row holds; with no reading at all a drive has none', async () => {
    const session = createSession({ clientTripId: uuid(9), startedAt: T0, origin: 'manual' });
    for (const r of rows(60, { speedMps: 15 })) appendRow(session, r, { unsafe: false, limitUsable: false, platform: 'ios' });
    session.pending = [];
    await createTripsRepo(db).insert({ client_trip_id: uuid(9), started_at: T0, tz: TZ, status: 'recording', weather: 'ice' }, T0);
    await createSamplesRepo(db).appendMany(uuid(9), rows(60, { speedMps: 15 }).map((r) => ({ ts: r.ts, row: r })));
    const h = build({ weatherReading: async () => reading(61) });
    h.source.setState({ capturing: true });
    await h.host.boot({ adopt: { session, detectors: createDetectors(() => 'x') } });
    await new Promise((r) => setTimeout(r, 0));
    await h.host.settled();
    expect((await createTripsRepo(db).get(uuid(9)))?.weather).toBe('ice');
    clock = T0 + 70_000;
    await h.host.suspendForSignOut();
    expect((await createTripsRepo(db).get(uuid(9)))).toMatchObject({ status: 'pending', weather: 'ice' });

    const offline = build({ weatherReading: async () => null });
    await offline.host.boot();
    clock = T0 + 100_000;
    await drive(offline, rows(60, { t0: T0 + 100_000, speedMps: 15 }));
    await new Promise((r) => setTimeout(r, 0));
    const other = offline.host.snapshot().clientTripId!;
    await offline.host.end();
    expect((await createTripsRepo(db).get(other))?.weather).toBeNull();
    expect(JSON.parse((await createQueueRepo(db).byKey(`trip:${other}`))!.payload_json)).not.toHaveProperty('weather');
    await offline.host.stop({ endOpenTrip: false });
  });
});

describe('the spot nudge', () => {
  const spotAhead = (): WatchSpot => ({ id: 'speeding:e1', kind: 'speeding', lat: START.lat, lng: START.lng + 600 / M_PER_DEG_LNG, headingDeg: 90 });

  test('published as the car comes up to a spot with RoadWise in front; never behind', async () => {
    const front = build({ spots: { readWatchSpots: async () => [spotAhead()] }, limits: fakeLimits(80 * 0.44704) });
    await front.host.boot();
    await drive(front, rows(40, { speedMps: 15 }));
    expect(front.host.snapshot().spotNudge).toMatchObject({ spotId: 'speeding:e1', kind: 'speeding' });
    await front.host.stop({ endOpenTrip: true });

    const behind = build({ spots: { readWatchSpots: async () => [spotAhead()] }, limits: fakeLimits(80 * 0.44704) });
    await behind.host.boot();
    await behind.host.start();
    behind.appState.set('background');
    await feed(behind, rows(40, { speedMps: 15 }));
    expect(behind.host.snapshot().spotNudge).toBeNull();
    await behind.host.stop({ endOpenTrip: true });
  });
});

describe('the break reminder', () => {
  const HOUR = 3_600_000;
  /** Driving speed is reached on the second row of `drive` (15 m/s from the tap). */
  const DROVE = T0 + 1000;
  const breaks = (h: H) => h.player.delivered.filter((d) => d.kind === 'break');

  test('after 2 h of driving, at the first stop in front: the soft tone and the words even with voice off, the band, the hour stored; then nothing until 3 h', async () => {
    const h = build({ voiceEnabled: () => false });
    await h.host.boot();
    await drive(h, rows(20, { speedMps: 15 }));
    const id = h.host.snapshot().clientTripId!;
    // A stop just before the mark gives nothing.
    await feed(h, rows(3, { t0: DROVE + 2 * HOUR - 9000, speedMps: 15 }));
    await feed(h, rows(5, { t0: DROVE + 2 * HOUR - 6000, speedMps: 0 }));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', stopped: true });
    expect(breaks(h)).toEqual([]);
    await feed(h, rows(3, { t0: DROVE + 2 * HOUR, speedMps: 15 }));
    const stopAt = DROVE + 2 * HOUR + 3000;
    await feed(h, rows(4, { t0: stopAt, speedMps: 0 }));
    await h.host.settled();
    expect(breaks(h)).toEqual([
      expect.objectContaining({ id: `break:${id}:2`, level: 1, kind: 'break', ts: stopAt + 1000, voice: 'Take a break soon', voiceAlways: true, intensity: 1 }),
    ]);
    expect(breaks(h)[0]!.suppressed).toBeUndefined();
    expect(breaks(h)[0]!.stillWanted!()).toBe(true);
    h.appState.set('background');
    expect(breaks(h)[0]!.stillWanted!()).toBe(false);
    h.appState.set('active');
    expect(h.host.snapshot().breakReminder).toEqual({ key: `break@${stopAt + 1000}`, at: stopAt + 1000, hours: 2 });
    expect(await createSettingsRepo(db).get(BREAK_KEY)).toEqual({ clientTripId: id, remindedH: 2, remindedAt: stopAt + 1000 });
    // More stops before 3 h: nothing more.
    await feed(h, rows(3, { t0: DROVE + 2 * HOUR + 20 * 60_000, speedMps: 15 }));
    await feed(h, rows(3, { t0: DROVE + 2 * HOUR + 20 * 60_000 + 3000, speedMps: 0 }));
    expect(breaks(h)).toHaveLength(1);
    // At 3 h, the next.
    await feed(h, rows(3, { t0: DROVE + 3 * HOUR, speedMps: 15 }));
    await feed(h, rows(3, { t0: DROVE + 3 * HOUR + 3000, speedMps: 0 }));
    expect(breaks(h).map((d) => d.id)).toEqual([`break:${id}:2`, `break:${id}:3`]);
    await h.host.end();
    expect(h.host.snapshot().breakReminder).toBeNull();
    await h.host.stop({ endOpenTrip: false });
  });

  test('behind it is never given; back in front at the stop it is', async () => {
    const h = build();
    await h.host.boot();
    await drive(h, rows(20, { speedMps: 15 }));
    await feed(h, rows(3, { t0: DROVE + 2 * HOUR, speedMps: 15 }));
    h.appState.set('background');
    await feed(h, rows(5, { t0: DROVE + 2 * HOUR + 3000, speedMps: 0 }));
    expect(breaks(h)).toEqual([]);
    expect(h.host.snapshot().breakReminder).toBeNull();
    // In front again, still stopped.
    h.appState.set('active');
    await feed(h, rows(1, { t0: DROVE + 2 * HOUR + 8000, speedMps: 0 }));
    expect(breaks(h)).toEqual([expect.objectContaining({ kind: 'break' })]);
    expect(breaks(h)[0]!.suppressed).toBeUndefined();
    await h.host.stop({ endOpenTrip: true });
  });

  test('a phone alert on the row the car stops at holds it (banner + 1 s) without using it up; it comes at the first stopped row after', async () => {
    const h = build();
    await h.host.boot();
    await drive(h, rows(20, { speedMps: 15 }));
    // Past 2 h, a hard brake (0.40 g, the GPS 2 m/s slower) as the car comes to a stop.
    const brakeAt = DROVE + 2 * HOUR + 2000;
    await feed(h, rows(3, { t0: DROVE + 2 * HOUR, speedMps: 15, over: (i) => (i === 2 ? { speed: 13, aLonMin: -0.4 } : {}) }));
    const alertAt = h.host.snapshot().lastAlert!.at;
    expect(alertAt).toBe(brakeAt);
    // Stopped from the next row: the second stopped row is still inside the alert's 2.5 s.
    await feed(h, rows(1, { t0: brakeAt + 1000, speedMps: 0 }));
    await feed(h, rows(1, { t0: brakeAt + 2000, speedMps: 0 }));
    expect(h.host.snapshot().stopped).toBe(true);
    expect(breaks(h)).toEqual([]);
    expect(h.host.snapshot().breakReminder).toBeNull();
    await feed(h, rows(1, { t0: brakeAt + 3000, speedMps: 0 }));
    expect(breaks(h)).toEqual([expect.objectContaining({ kind: 'break', ts: brakeAt + 3000 })]);
    await h.host.stop({ endOpenTrip: true });
  });

  test('dropped unplayed (RoadWise behind before it started): the hour is not stored and the next stop in front gives it', async () => {
    const h = build();
    await h.host.boot();
    await drive(h, rows(20, { speedMps: 15 }));
    const id = h.host.snapshot().clientTripId!;
    await feed(h, rows(3, { t0: DROVE + 2 * HOUR, speedMps: 15 }));
    // A sound still plays ahead of it; RoadWise goes behind before it starts.
    h.player.paused = true;
    await feed(h, rows(2, { t0: DROVE + 2 * HOUR + 3000, speedMps: 0 }));
    expect(breaks(h)).toHaveLength(1);
    h.appState.set('background');
    h.player.resume();
    await h.host.settled();
    expect(await createSettingsRepo(db).get(BREAK_KEY)).toBeNull();
    // In front at the next stop: given again, and this time it plays and is stored.
    h.appState.set('active');
    await feed(h, rows(3, { t0: DROVE + 2 * HOUR + 60_000, speedMps: 15 }));
    await feed(h, rows(2, { t0: DROVE + 2 * HOUR + 63_000, speedMps: 0 }));
    await h.host.settled();
    expect(breaks(h).map((d) => d.id)).toEqual([`break:${id}:2`, `break:${id}:2`]);
    expect(await createSettingsRepo(db).get(BREAK_KEY)).toEqual({ clientTripId: id, remindedH: 2, remindedAt: DROVE + 2 * HOUR + 64_000 });
    await h.host.stop({ endOpenTrip: true });
  });

  test('a player that never asks about it (the stand-in when the sounds failed to load) still counts it as given: once per stop, the hour stored', async () => {
    const h = build();
    // Like the stand-in player: plays nothing and never reads stillWanted.
    h.player.deliver = async (d) => {
      h.player.delivered.push(d);
    };
    await h.host.boot();
    await drive(h, rows(20, { speedMps: 15 }));
    const id = h.host.snapshot().clientTripId!;
    await feed(h, rows(3, { t0: DROVE + 2 * HOUR, speedMps: 15 }));
    const stopAt = DROVE + 2 * HOUR + 3000;
    await feed(h, rows(2, { t0: stopAt, speedMps: 0 }));
    await h.host.settled();
    // The whole stop: one reminder, one band.
    await feed(h, rows(20, { t0: stopAt + 2000, speedMps: 0 }));
    await h.host.settled();
    expect(breaks(h)).toHaveLength(1);
    expect(h.host.snapshot().breakReminder).toMatchObject({ key: `break@${stopAt + 1000}`, hours: 2 });
    expect(await createSettingsRepo(db).get(BREAK_KEY)).toEqual({ clientTripId: id, remindedH: 2, remindedAt: stopAt + 1000 });
    await h.host.stop({ endOpenTrip: true });
  });

  test('a drive taken up after a relaunch keeps the hour it was reminded at; another drive’s mark is ignored', async () => {
    const adopt = async (mark: unknown) => {
      const session = createSession({ clientTripId: uuid(9), startedAt: T0, origin: 'manual' });
      for (const r of rows(60, { speedMps: 15 })) appendRow(session, r, { unsafe: false, limitUsable: false, platform: 'ios' });
      session.pending = [];
      await createTripsRepo(db).insert({ client_trip_id: uuid(9), started_at: T0, tz: TZ, status: 'recording' }, T0);
      await createSamplesRepo(db).appendMany(uuid(9), rows(60, { speedMps: 15 }).map((r) => ({ ts: r.ts, row: r })));
      await createSettingsRepo(db).set(BREAK_KEY, mark);
      const h = build();
      h.source.setState({ capturing: true });
      clock = T0 + 2 * HOUR + 30 * 60_000;
      await h.host.boot({ adopt: { session, detectors: createDetectors(() => 'x') } });
      await new Promise((r) => setTimeout(r, 0));
      await h.host.settled();
      return h;
    };
    // Reminded at 2 h before the relaunch: a stop at 2.5 h gives nothing; at 3 h it does.
    const h = await adopt({ clientTripId: uuid(9), remindedH: 2 });
    await feed(h, rows(3, { t0: DROVE + 2 * HOUR + 30 * 60_000, speedMps: 15 }));
    await feed(h, rows(4, { t0: DROVE + 2 * HOUR + 30 * 60_000 + 3000, speedMps: 0 }));
    expect(breaks(h)).toEqual([]);
    await feed(h, rows(3, { t0: DROVE + 3 * HOUR, speedMps: 15 }));
    await feed(h, rows(3, { t0: DROVE + 3 * HOUR + 3000, speedMps: 0 }));
    expect(breaks(h).map((d) => d.id)).toEqual([`break:${uuid(9)}:3`]);
    await h.host.stop({ endOpenTrip: true });

    db = await createSqlJsDb();
    await migrate(db);
    await createSettingsRepo(db).set('device.lastUserId', 'user-1');
    const other = await adopt({ clientTripId: uuid(8), remindedH: 5 });
    await feed(other, rows(3, { t0: DROVE + 2 * HOUR + 30 * 60_000, speedMps: 15 }));
    await feed(other, rows(3, { t0: DROVE + 2 * HOUR + 30 * 60_000 + 3000, speedMps: 0 }));
    expect(breaks(other).map((d) => d.id)).toEqual([`break:${uuid(9)}:2`]);
    await other.host.stop({ endOpenTrip: true });
  });
});

describe('iOS: the drive detector', () => {
  test('Start: native opens a journaled drive at the tap and the host takes it in at once (no capture of ours, the Live Activity from the tap); a touch moves native’s wait on; Cancel ends it unsaved and its journal goes', async () => {
    const h = buildIos();
    await h.host.boot();
    expect(await h.host.start()).toEqual({ ok: true, waiting: true });
    expect(h.source.calls).not.toContain('startCapture:mounted');
    expect(h.detect.calls).toContain('startWaiting');
    const id = h.host.snapshot().clientTripId!;
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', origin: 'manual', startedAt: T0, waiting: { since: T0, phase: 'waiting' } });
    expect(h.detect.snapshot).toMatchObject({ state: 'recording', origin: 'manual', driveId: id, waitUntil: T0 + WAIT_TOTAL_MS });
    expect(await createTripsRepo(db).get(id)).toMatchObject({ status: 'recording', origin: 'manual', start_source: 'wake', started_at: T0 });
    expect(await createSettingsRepo(db).get(JOURNAL_LINK_KEY)).toEqual({ driveId: id, clientTripId: id });
    expect(h.host.captureActive()).toBe(true);
    expect(h.display.log[0]).toMatch(/^start /);
    clock = T0 + 60_000;
    h.host.touchWaiting();
    await h.host.settled();
    expect(h.detect.calls).toContain('extendWaiting');
    expect(h.detect.snapshot.waitUntil).toBe(T0 + 60_000 + WAIT_TOTAL_MS);
    // Native's rows reach the drive live: the sign is the drive's own (the Live Activity's), while it waits.
    await feedIos(h, rows(5, { t0: T0 + 61_000, speedMps: 0 }));
    expect(h.host.snapshot()).toMatchObject({ limitMph: 35, lastRowTs: T0 + 65_000, waiting: { since: T0 + 60_000 } });
    expect(h.display.states.at(-1)).toMatchObject({ limit: 35 });
    await h.host.cancelWaiting();
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', waiting: null, lastFinalized: { clientTripId: id, ok: true, dropped: 'no_movement' } });
    expect(h.source.calls).toContain('stopCapture');
    expect(h.detect.snapshot.state).not.toBe('recording');
    expect(h.detect.journal.has(id)).toBe(false);
    expect(h.display.log.at(-1)).toBe('end');
    expect(await tripCount()).toBe(0);
    expect(await readDropNotice(db)).toBeNull();
    await h.host.stop({ endOpenTrip: true });
  });

  test('Start while native already records (an automatic drive JS has not taken in yet) is refused as busy; while one records here too', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    h.detect.confirm({ driveId: NATIVE, startedAt: T0 });
    expect(await h.host.start()).toEqual({ ok: false, reason: 'busy' });
    await new Promise((r) => setTimeout(r, 0));
    await h.host.settled();
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: NATIVE, origin: 'auto', waiting: null });
    expect(await h.host.start()).toEqual({ ok: false, reason: 'busy' });
    await h.host.stop({ endOpenTrip: false });
  });

  test('iOS: every state published from the tap is the drive, waiting until driving speed, never idle (a publish from elsewhere meanwhile too)', async () => {
    const h = buildIos();
    await h.host.boot();
    const seen = recordStates(h.host);
    await h.host.start();
    h.appState.set('background');
    h.appState.set('active');
    await feedIos(h, rows(16, { speedMps: 15 }).map((r, i) => ({ ...r, lng: START.lng + (i * 15) / M_PER_DEG_LNG })));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', origin: 'manual', waiting: null });
    onScreenFromTap(seen);
    await h.host.stop({ endOpenTrip: false });
  });

  test('a waiting drive’s still end waits for its wait (the touches): parked past 5 min after a touch, it records on; at its deadline it ends unsaved', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.host.start();
    const touched = T0 + 240_000;
    clock = touched;
    h.host.touchWaiting();
    await feedIos(h, rows(200, { t0: T0 + 241_000, speedMps: 0 }));
    h.scheduler.fire();
    await h.host.settled();
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', waiting: { since: touched } });
    clock = touched + WAIT_TOTAL_MS;
    h.scheduler.fire();
    await h.host.settled();
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', waiting: null, lastFinalized: { dropped: 'no_movement' } });
    expect(await readDropNotice(db)).toBeNull();
    await h.host.stop({ endOpenTrip: false });
  });

  test('a confirmed drive is adopted from the journal: native’s id, its traced start, every row once; live rows follow in order (a gap filled, a repeat dropped)', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    const list = rows(40, { speedMps: 15 });
    await confirm(h, list);
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: NATIVE, origin: 'auto', startedAt: T0, waiting: null, lastRowTs: T0 + 39_000 });
    expect(h.source.calls).not.toContain('startCapture:mounted');
    expect(h.host.captureActive()).toBe(true);
    // A gap: seq 41 and 42 never reached JS live (journaled only); 43 arrives and the gap is read from the journal first.
    const next = rows(3, { t0: T0 + 40_000, speedMps: 15 });
    h.link.lossy = true;
    h.detect.emitRows(journalRows(next.slice(0, 2)));
    h.link.lossy = false;
    clock = T0 + 43_000;
    h.detect.emitRows(journalRows(next.slice(2)));
    await h.host.settled();
    expect(h.detect.calls).toContain(`readRows:${NATIVE}:40:300`);
    expect(h.host.snapshot().lastRowTs).toBe(T0 + 42_000);
    // A repeat (seq 43 again, or an older one) is dropped.
    h.source.emit('row', { ...next[2]!, seq: 43, ts: T0 + 50_000 } as never);
    h.source.emit('row', { ...next[0]!, seq: 3, ts: T0 + 51_000 } as never);
    await h.host.settled();
    expect(h.host.snapshot().lastRowTs).toBe(T0 + 42_000);
    // The checkpoint keeps the journal's place on the trip; the stored rows carry no `seq`.
    expect((await db.execute('SELECT last_seq FROM trips')).rows).toEqual([{ last_seq: 30 }]);
    const stored = (await db.execute('SELECT row_json FROM samples')).rows.map((r) => JSON.parse(String(r.row_json)) as Record<string, unknown>);
    expect(stored.length).toBe(30);
    expect(stored.some((r) => 'seq' in r)).toBe(false);
    await h.host.stop({ endOpenTrip: false });
  });

  test('the alerts on a journal drained as a drive is taken in (old news) neither sound nor show nor shake; live rows after them sound', async () => {
    const h = buildIos();
    await h.host.boot();
    h.host.setHudVisible(true);
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    // 56 mph on a 35: speeding from the journal's rows on.
    await confirm(h, rows(40, { speedMps: 25 }));
    const replayed = h.player.delivered.filter((d) => d.kind === 'speeding');
    expect(replayed.length).toBeGreaterThan(0);
    expect(replayed.every((d) => d.suppressed === true)).toBe(true);
    expect(h.host.snapshot()).toMatchObject({ speedingOver: true, lastAlert: null, lastShake: null });
    await feedIos(h, rows(20, { t0: T0 + 40_000, speedMps: 25 }));
    const live = h.player.delivered.filter((d) => d.kind === 'speeding').slice(replayed.length);
    expect(live.some((d) => d.suppressed !== true)).toBe(true);
    await h.host.stop({ endOpenTrip: false });
  });

  test('the break reminder: stopped rows read from the journal (a gap filled) past 2 h never give it, nor count as a stop; live ones do', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(40, { speedMps: 15 }));
    const HOUR = 3_600_000;
    await feedIos(h, rows(3, { t0: T0 + 1000 + 2 * HOUR, speedMps: 15 }));
    // Four stopped rows reach the journal only; the next arrives live, so all five are read from
    // the journal (replayed) and its live copy is a repeat.
    const stop = rows(7, { t0: T0 + 1000 + 2 * HOUR + 3000, speedMps: 0 });
    h.link.lossy = true;
    h.detect.emitRows(journalRows(stop.slice(0, 4)));
    h.link.lossy = false;
    await feedIos(h, stop.slice(4, 5));
    expect(h.detect.calls.some((c) => c.startsWith(`readRows:${NATIVE}:`))).toBe(true);
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', stopped: true, lastRowTs: stop[4]!.ts });
    expect(h.player.delivered.filter((d) => d.kind === 'break')).toEqual([]);
    // The first live stopped row is one, not two in a row; the second gives it.
    await feedIos(h, stop.slice(5, 6));
    expect(h.player.delivered.filter((d) => d.kind === 'break')).toEqual([]);
    await feedIos(h, stop.slice(6));
    expect(h.player.delivered.filter((d) => d.kind === 'break')).toEqual([expect.objectContaining({ ts: stop[6]!.ts })]);
    await h.host.stop({ endOpenTrip: false });
  });

  test('journal rows go only to the native drive they belong to: with a recovered drive open (no journal of its own), a native drive’s rows are never added to it', async () => {
    const session = createSession({ clientTripId: uuid(9), startedAt: T0, origin: 'manual' });
    const own = rows(30, { speedMps: 15 });
    for (const r of own) appendRow(session, r, { unsafe: false, limitUsable: false, platform: 'ios' });
    session.pending = [];
    await createTripsRepo(db).insert({ client_trip_id: uuid(9), started_at: T0, tz: TZ, status: 'recording' }, T0);
    await createSamplesRepo(db).appendMany(uuid(9), own.map((r) => ({ ts: r.ts, row: r })));
    const h = buildIos();
    await h.host.boot({ adopt: { session, detectors: createDetectors(() => 'x') } });
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: uuid(9) });
    const before = h.host.snapshot().lastRowTs;
    // Native confirms a drive of its own meanwhile: refused (one is open), and its rows stay out.
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(40, { t0: T0 + 60_000, speedMps: 15 }));
    h.detect.emitRows(journalRows(rows(5, { t0: T0 + 100_000, speedMps: 15 })));
    await h.host.settled();
    expect(h.host.snapshot()).toMatchObject({ clientTripId: uuid(9), lastRowTs: before });
    expect(await createSamplesRepo(db).count(uuid(9))).toBe(30);
    expect(h.errors).toContain('driveStarted: a native drive started while another is open');
    await h.host.stop({ endOpenTrip: false });
  });

  test('an automatic drive that is not kept leaves a notice marked automatic (Home says nothing); a Start-card one is marked manual', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    // Never above walking pace: not driven.
    await confirm(h, rows(40, { speedMps: 0.5 }));
    clock = T0 + 45_000;
    h.detect.endFor('walking', T0 + 45_000);
    await new Promise((r) => setTimeout(r, 0));
    await h.host.untilIdle();
    expect(h.host.snapshot().lastFinalized).toMatchObject({ ok: true, dropped: expect.any(String) });
    const auto = (await readDropNotice(db))!;
    expect(auto).toMatchObject({ clientTripId: NATIVE, origin: 'auto' });
    expect(isManualDrop(auto)).toBe(false);
    await h.host.stop({ endOpenTrip: false });

    const still = rows(30, { speedMps: 0 });
    const session = createSession({ clientTripId: uuid(9), startedAt: T0, origin: 'manual' });
    for (const r of still) appendRow(session, r, { unsafe: false, limitUsable: false, platform: 'ios' });
    session.pending = [];
    await createTripsRepo(db).insert({ client_trip_id: uuid(9), started_at: T0, tz: TZ, status: 'recording' }, T0);
    const m = build();
    m.source.setState({ capturing: true });
    await m.host.boot({ adopt: { session, detectors: createDetectors(() => 'x') } });
    clock = T0 + 31_000;
    await m.host.end();
    expect(await readDropNotice(db)).toMatchObject({ clientTripId: uuid(9), origin: 'manual' });
  });

  test('native stops on its own: the drive ends where the car last moved, is stored, and its journal is deleted; no stopCapture', async () => {
    const h = buildIos();
    await h.host.boot();
    h.detect.setPermissions({});
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    const list = [...rows(60, { speedMps: 15 }), ...rows(30, { t0: T0 + 60_000, speedMps: 0 }).map((r) => ({ ...r, lng: START.lng + (59 * 15) / M_PER_DEG_LNG }))];
    await confirm(h, list);
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', origin: 'auto' });
    const callsBefore = h.source.calls.length;
    clock = T0 + 95_000;
    h.detect.endFor('walking', T0 + 95_000);
    await new Promise((r) => setTimeout(r, 0));
    await h.host.untilIdle();
    await h.host.settled();
    expect(h.host.snapshot().lastFinalized).toMatchObject({ clientTripId: NATIVE, ok: true, endCause: 'walking' });
    expect((await createTripsRepo(db).get(NATIVE))).toMatchObject({ status: 'pending', origin: 'auto', ended_at: T0 + 60_000 });
    expect(h.source.calls.slice(callsBefore)).not.toContain('stopCapture');
    expect(h.detect.calls).toContain(`discardDrive:${NATIVE}`);
    expect(h.detect.journal.has(NATIVE)).toBe(false);
    await h.host.stop({ endOpenTrip: false });
  });

  test('End: the engine’s end goes to native through stopCapture (the cut), then the journal is deleted', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(60, { speedMps: 15 }));
    clock = T0 + 61_000;
    await h.host.end();
    await h.host.settled();
    expect(h.source.calls).toContain('stopCapture');
    expect(h.detect.calls).toContain(`discardDrive:${NATIVE}`);
    expect(h.detect.journal.has(NATIVE)).toBe(false);
    await h.host.stop({ endOpenTrip: false });
  });

  test('"Not driving?" tells native before the trip goes; a trip that cannot be deleted never leaves native recording, and the next launch deletes it', async () => {
    let failWrites = false;
    const failing: Db = {
      ...db,
      transaction: ((fn: never) => (failWrites ? Promise.reject(new Error('disk full')) : db.transaction(fn))) as Db['transaction'],
    } as Db;
    const h = buildIos({ db: failing });
    const tripWhenTold: unknown[] = [];
    const told = h.detect.notDriving.bind(h.detect);
    h.detect.notDriving = async () => {
      tripWhenTold.push(await createTripsRepo(db).get(NATIVE));
      expect(await createSettingsRepo(db).get(CANCEL_KEY)).toEqual({ clientTripId: NATIVE, driveId: NATIVE, localDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
      return told();
    };
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(60, { speedMps: 15 }));
    failWrites = true;
    expect(await h.host.cancelDrive()).toBe(true);
    await h.host.settled();
    // Native was told first (the trip still there), and rests: nothing more records.
    expect(tripWhenTold).toEqual([expect.objectContaining({ client_trip_id: NATIVE })]);
    expect(h.detect.snapshot.state).toBe('suppressed');
    expect(h.detect.journal.has(NATIVE)).toBe(false);
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', lastFinalized: { dropped: 'cancelled' } });
    // The trip could not go: the marker stays, and the next launch finishes the cancel.
    expect(await createTripsRepo(db).get(NATIVE)).not.toBeNull();
    failWrites = false;
    await h.host.stop({ endOpenTrip: false });
    expect(await finishPendingCancel(db, h.detect)).toBe(NATIVE);
    expect(await createTripsRepo(db).get(NATIVE)).toBeNull();
    expect(await createSettingsRepo(db).get(CANCEL_KEY)).toBeNull();
    expect(await finishPendingCancel(db, h.detect)).toBeNull();
  });

  test('killed between the marker and native: the next launch cancels native’s drive and deletes the trip', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(60, { speedMps: 15 }));
    await h.host.stop({ endOpenTrip: false });
    // The process died right after writing the marker: native still records, the trip is stored.
    await createSettingsRepo(db).set(CANCEL_KEY, { clientTripId: NATIVE, driveId: NATIVE });
    expect(h.detect.snapshot).toMatchObject({ state: 'recording', driveId: NATIVE });
    const day = (await createTripsRepo(db).get(NATIVE))!.local_day;
    expect(await finishPendingCancel(db, h.detect)).toBe(NATIVE);
    expect(h.detect.snapshot.state).toBe('suppressed');
    expect(h.detect.journal.has(NATIVE)).toBe(false);
    expect(await createTripsRepo(db).get(NATIVE)).toBeNull();
    // A marker an older build wrote has no day: the ride takes the trip's.
    expect(JSON.parse((await createQueueRepo(db).byKey(`passenger:${NATIVE}`))!.payload_json)).toEqual({ clientTripId: NATIVE, localDay: day });
    // A fresh host finds nothing to take in.
    const next = buildIos({ detect: h.detect as DriveDetectApi, source: h.source });
    await next.host.boot();
    await next.host.settled();
    expect(next.host.snapshot().status).toBe('idle');
    expect(await tripCount()).toBe(0);
    await next.host.stop({ endOpenTrip: false });
  });

  test('"Not driving?" tells native (it discards and rests); the trip goes; no stopCapture', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(60, { speedMps: 15 }));
    expect(await h.host.cancelDrive()).toBe(true);
    await h.host.settled();
    expect(h.detect.calls).toContain('notDriving');
    expect(h.source.calls).not.toContain('stopCapture');
    expect(await createTripsRepo(db).get(NATIVE)).toBeNull();
    expect(await createSettingsRepo(db).get(JOURNAL_LINK_KEY)).toBeNull();
    await h.host.stop({ endOpenTrip: false });
  });

  test('"Not driving?" racing native’s own stop (native ended the drive before it was told): the ended journal is discarded too, and the trip never comes back', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(60, { speedMps: 15 }));
    const cancelled = h.host.cancelDrive();
    h.detect.endFor('walking', clock);
    expect(await cancelled).toBe(true);
    await h.host.settled();
    expect(h.detect.calls).toContain(`discardDrive:${NATIVE}`);
    expect(h.detect.journal.has(NATIVE)).toBe(false);
    expect(await createTripsRepo(db).get(NATIVE)).toBeNull();
    expect(await tripCount()).toBe(0);
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', lastFinalized: { dropped: 'cancelled' } });
    await h.host.stop({ endOpenTrip: false });
  });

  test('boot: a drive native ended while JS was away is stored from the journal and the journal deleted; a live one is adopted and keeps recording', async () => {
    const pre = buildIos();
    // A first process: native records and ends a drive, then a second one is still recording, with no JS.
    await pre.detect.setArmed(true, 'user-1');
    pre.detect.wake();
    const ended = [...rows(60, { speedMps: 15 }), ...rows(30, { t0: T0 + 60_000, speedMps: 0 }).map((r) => ({ ...r, lng: START.lng + (59 * 15) / M_PER_DEG_LNG }))];
    clock = T0 + 91_000;
    pre.detect.confirm({ driveId: uuid(70), startedAt: T0, rows: journalRows(ended) });
    pre.detect.endFor('still', T0 + 91_000);
    pre.detect.wake();
    const live = rows(40, { t0: T0 + 1_000_000, speedMps: 15 });
    clock = T0 + 1_041_000;
    pre.detect.confirm({ driveId: uuid(71), startedAt: T0 + 1_000_000, rows: journalRows(live) });

    const h = buildIos({ detect: pre.detect as DriveDetectApi, source: pre.source }, { appState: 'background' });
    h.detect.calls.length = 0;
    const pushed: PushToStartRequest[] = [];
    const host = createDriveHost({
      db,
      source: pre.source,
      detect: pre.detect,
      limits: fakeLimits(),
      player: fakePlayer(),
      display: h.display,
      now: () => clock,
      tz: () => TZ,
      newId: () => uuid((ids += 1)),
      appVersion: '2.0.0',
      scheduler: manualScheduler(),
      appState: h.appState,
      weather: async () => null,
      spots: { readWatchSpots: async () => [] },
      pushToStart: async (req) => {
        pushed.push(req);
        return true;
      },
    });
    await host.boot();
    await host.settled();
    expect(await createTripsRepo(db).get(uuid(70))).toMatchObject({ status: 'pending', ended_at: T0 + 60_000 });
    expect(pre.detect.journal.has(uuid(70))).toBe(false);
    expect(host.snapshot()).toMatchObject({ status: 'recording', clientTripId: uuid(71), origin: 'auto', lastRowTs: T0 + 1_039_000 });
    expect(host.captureActive()).toBe(true);
    // Behind: the server is asked to push-start the Live Activity, once; nothing started locally.
    await new Promise((r) => setTimeout(r, 0));
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({ clientTripId: uuid(71), startedAt: T0 + 1_000_000, state: { unit: 'mph', weatherKind: null } });
    // Pushed once the journal is in: the drive's own speed and limit (34 mph on a 35), never a made-up 0 or a blank.
    expect(pushed[0]!.state).toMatchObject({ speed: 34, limit: 35 });
    expect(h.display.log.filter((l) => l.startsWith('start'))).toEqual([]);
    // Back in front: the Live Activity is adopted (or started) here.
    h.appState.set('active');
    await host.settled();
    expect(h.display.log.some((l) => l.startsWith('start'))).toBe(true);
    await host.stop({ endOpenTrip: false });
  });

  test('signed out, native drives are refused (no trip, native left alone) and kept: the same driver signing in again takes them in', async () => {
    const h = buildIos({ signedOut: true });
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    // Ended while signed out (taken in nowhere), then a live one.
    h.detect.wake();
    const parkedLng = START.lng + (59 * 15) / M_PER_DEG_LNG;
    const ended = [...rows(60, { speedMps: 15 }), ...rows(30, { t0: T0 + 60_000, speedMps: 0 }).map((r) => ({ ...r, lng: parkedLng }))];
    await confirm(h, ended, { driveId: uuid(60) });
    expect(h.host.snapshot().status).toBe('idle');
    clock = T0 + 95_000;
    h.detect.endFor('still', T0 + 95_000);
    await new Promise((r) => setTimeout(r, 0));
    await h.host.settled();
    h.detect.wake();
    await confirm(h, rows(30, { t0: T0 + 2_000_000, speedMps: 15 }), { driveId: uuid(61) });
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', clientTripId: null });
    expect(await tripCount()).toBe(0);
    expect(h.host.captureActive()).toBe(false);
    expect(h.source.calls).not.toContain('stopCapture');
    expect(h.detect.calls.filter((c) => c.startsWith('discardDrive') || c === 'notDriving')).toEqual([]);
    expect([...h.detect.journal.keys()].sort()).toEqual([uuid(60), uuid(61)]);
    // The same driver signs in again: the ended drive is stored, the live one adopted.
    await h.host.signedInAgain();
    await h.host.settled();
    expect(await createTripsRepo(db).get(uuid(60))).toMatchObject({ status: 'pending' });
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: uuid(61) });
    expect(h.host.captureActive()).toBe(true);
    await h.host.stop({ endOpenTrip: false });
  });

  test('a host launched signed out leaves native’s journals for the next sign-in, and refuses a drive that starts meanwhile', async () => {
    const pre = buildIos();
    await pre.detect.setArmed(true, 'user-1');
    pre.detect.wake();
    clock = T0 + 41_000;
    pre.detect.confirm({ driveId: uuid(62), startedAt: T0, rows: journalRows(rows(40, { speedMps: 15 })) });
    const h = buildIos({ detect: pre.detect as DriveDetectApi, source: pre.source, signedOut: true });
    h.source.setState({ capturing: true });
    await h.host.boot();
    await h.host.settled();
    expect(h.host.snapshot().status).toBe('idle');
    expect(await tripCount()).toBe(0);
    // Native's capture is not ours to stop while signed out.
    expect(h.source.calls).not.toContain('stopCapture');
    expect(await h.host.start()).toEqual({ ok: false, reason: 'error' });
    await h.host.resumeAfterSignIn();
    await h.host.settled();
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: uuid(62), lastRowTs: T0 + 39_000 });
    await h.host.stop({ endOpenTrip: false });
  });

  /** A first process: native records and ends these drives with no JS (each `rows` from its traced start, then parked). */
  function journaledWithoutJs(drives: { id: string; t0: number; moving: number }[]): I {
    const pre = buildIos();
    void pre.detect.setArmed(true, 'user-1');
    for (const d of drives) {
      pre.detect.wake();
      const moving = rows(d.moving, { t0: d.t0, speedMps: 15 });
      const parked = rows(30, { t0: d.t0 + d.moving * 1000, speedMps: 0 }).map((r) => ({ ...r, lng: moving.at(-1)!.lng }));
      clock = d.t0 + (d.moving + 30) * 1000;
      pre.detect.confirm({ driveId: d.id, startedAt: d.t0, rows: journalRows([...moving, ...parked]) });
      pre.detect.endFor('still', clock);
    }
    return pre;
  }

  test('boot: an ended journal longer than the per-launch replay budget, and a second one in the same launch, are both read to their end and stored whole', async () => {
    const pre = journaledWithoutJs([
      { id: uuid(90), t0: T0, moving: MAX_JOURNAL_REPLAY_ROWS + 300 },
      { id: uuid(91), t0: T0 + 5_000_000, moving: 120 },
    ]);
    const h = buildIos({ detect: pre.detect as DriveDetectApi, source: pre.source });
    await h.host.boot();
    await h.host.settled();
    const long = (await createTripsRepo(db).get(uuid(90)))!;
    expect(long).toMatchObject({ status: 'pending', ended_at: T0 + (MAX_JOURNAL_REPLAY_ROWS + 300) * 1000 });
    expect(long.miles).toBeCloseTo(((MAX_JOURNAL_REPLAY_ROWS + 299) * 15) / 1609.344, 1);
    expect(await createTripsRepo(db).get(uuid(91))).toMatchObject({ status: 'pending', ended_at: T0 + 5_000_000 + 120_000 });
    expect(pre.detect.journal.size).toBe(0);
    expect(await readDropNotice(db)).toBeNull();
    await h.host.stop({ endOpenTrip: false });
  });

  test('boot: an ended journal that cannot be read to its end is never finalized or deleted: stored as far as read, it is finished at the next launch', async () => {
    const pre = journaledWithoutJs([{ id: uuid(92), t0: T0, moving: 900 }]);
    const readRows = pre.detect.readRows.bind(pre.detect);
    let failAt: number | null = 600;
    pre.detect.readRows = (id, after, limit) => (failAt !== null && after >= failAt ? Promise.reject(new Error('io')) : readRows(id, after, limit));
    const first = buildIos({ detect: pre.detect as DriveDetectApi, source: pre.source });
    await first.host.boot();
    await first.host.settled();
    expect(first.host.snapshot().status).toBe('idle');
    expect(await createTripsRepo(db).get(uuid(92))).toMatchObject({ status: 'recording', last_seq: 600 });
    expect(pre.detect.journal.has(uuid(92))).toBe(true);
    expect(first.host.snapshot().lastFinalized).toBeNull();
    await first.host.stop({ endOpenTrip: false });
    // The next launch reads the rest and ends it where native did.
    failAt = null;
    const next = buildIos({ detect: pre.detect as DriveDetectApi, source: pre.source });
    await next.host.boot();
    await next.host.settled();
    expect(await createTripsRepo(db).get(uuid(92))).toMatchObject({ status: 'pending', ended_at: T0 + 900_000 });
    expect(pre.detect.journal.has(uuid(92))).toBe(false);
    await next.host.stop({ endOpenTrip: false });
  });

  test('a drive taken in behind (an automatic one) is pushed; one in front starts the Live Activity locally (a Start-card drive at the tap)', async () => {
    const pushed: PushToStartRequest[] = [];
    const h = buildIos({ pushToStart: async (req) => (pushed.push(req), true) });
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    h.appState.set('background');
    await confirm(h, rows(30, { speedMps: 15 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(h.host.snapshot().origin).toBe('auto');
    expect(pushed).toEqual([expect.objectContaining({ clientTripId: NATIVE, leg: 0, startedAt: T0 })]);
    expect(h.display.log.filter((l) => l.startsWith('start'))).toEqual([]);
    await h.host.stop({ endOpenTrip: false });

    const f = buildIos({ pushToStart: async (req) => (pushed.push(req), true) });
    await f.host.boot();
    await f.host.start();
    expect(f.display.log[0]).toMatch(/^start /);
    expect(pushed.map((r) => r.clientTripId)).toEqual([NATIVE]);
    await f.host.stop({ endOpenTrip: false });
  });

  test('a Start-card drive set off within 5 min where a drive ended is a drive of its own at driving speed (native’s journal feeds it); a Start that is cancelled leaves the drive before as it was', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    const parkedLng = START.lng + (59 * 15) / M_PER_DEG_LNG;
    await confirm(h, [...rows(60, { speedMps: 15 }), ...rows(30, { t0: T0 + 60_000, speedMps: 0 }).map((r) => ({ ...r, lng: parkedLng }))]);
    clock = T0 + 95_000;
    h.detect.endFor('still', T0 + 95_000);
    await new Promise((r) => setTimeout(r, 0));
    await h.host.untilIdle();
    expect(await createTripsRepo(db).get(NATIVE)).toMatchObject({ status: 'pending' });
    const upload = (await createQueueRepo(db).byKey(`trip:${NATIVE}`))!;

    // A Start 1 min later that never reaches driving speed: cancelled, the drive before untouched.
    clock = T0 + 155_000;
    await h.host.start();
    await feedIos(h, rows(5, { t0: T0 + 156_000, speedMps: 0 }).map((r) => ({ ...r, lng: parkedLng })));
    await h.host.cancelWaiting();
    expect(await createTripsRepo(db).get(NATIVE)).toMatchObject({ status: 'pending' });
    expect(await createQueueRepo(db).byKey(`trip:${NATIVE}`)).toMatchObject({ id: upload.id, next_attempt_at: upload.next_attempt_at });
    expect(await tripCount()).toBe(1);

    // Again 1 min later, and it drives off: a drive of its own, the one before as it ended.
    clock = T0 + 215_000;
    await h.host.start();
    const manual = h.host.snapshot().clientTripId!;
    expect(manual).not.toBe(NATIVE);
    await feedIos(h, rows(5, { t0: T0 + 216_000, speedMps: 0 }).map((r) => ({ ...r, lng: parkedLng })));
    expect(h.host.snapshot()).toMatchObject({ clientTripId: manual, waiting: { phase: 'waiting' } });
    await feedIos(h, rows(100, { t0: T0 + 221_000, speedMps: 15 }).map((r) => ({ ...r, lng: r.lng - START.lng + parkedLng })));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: manual, waiting: null, lastRowTs: T0 + 320_000 });
    expect(await createTripsRepo(db).get(manual)).toMatchObject({ status: 'recording' });
    expect(await createTripsRepo(db).get(NATIVE)).toMatchObject({ status: 'pending' });
    expect(await createSettingsRepo(db).get(JOURNAL_LINK_KEY)).toEqual({ driveId: manual, clientTripId: manual });
    // Live rows go on into it.
    await feedIos(h, rows(5, { t0: T0 + 321_000, speedMps: 15 }).map((r) => ({ ...r, lng: r.lng - START.lng + parkedLng + (100 * 15) / M_PER_DEG_LNG })));
    expect(h.host.snapshot().lastRowTs).toBe(T0 + 325_000);
    clock = T0 + 326_000;
    expect(await h.host.end()).toEqual({ clientTripId: manual, dropped: null });
    await h.host.settled();
    expect(await tripCount()).toBe(2);
    expect(await createTripsRepo(db).get(NATIVE)).toMatchObject({ status: 'pending', started_at: T0 });
    expect(await createTripsRepo(db).get(manual)).toMatchObject({ status: 'pending', origin: 'manual' });
    await h.host.stop({ endOpenTrip: false });
  });

  test('behind, a drive confirmed soon after a stop asks for its own push (leg 0; the first drive’s Live Activity ended with it)', async () => {
    const pushed: PushToStartRequest[] = [];
    const h = buildIos({ pushToStart: async (req) => (pushed.push(req), true) }, { appState: 'background' });
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    const parkedLng = START.lng + (59 * 15) / M_PER_DEG_LNG;
    const first = [...rows(60, { speedMps: 15 }), ...rows(30, { t0: T0 + 60_000, speedMps: 0 }).map((r) => ({ ...r, lng: parkedLng }))];
    await confirm(h, first);
    await new Promise((r) => setTimeout(r, 0));
    expect(pushed.map((r) => [r.clientTripId, r.leg])).toEqual([[NATIVE, 0]]);
    clock = T0 + 95_000;
    h.detect.endFor('still', T0 + 95_000);
    await new Promise((r) => setTimeout(r, 0));
    await h.host.untilIdle();
    expect(h.display.log.at(-1)).toBe('end');
    // 2 min later the car sets off again from where it parked: native's new drive is a trip of its own.
    const SECOND = '22222222-2222-4222-8222-222222222222';
    h.detect.wake();
    const again = rows(30, { t0: T0 + 215_000, speedMps: 15 }).map((r) => ({ ...r, lng: r.lng - START.lng + parkedLng }));
    await confirm(h, again, { driveId: SECOND });
    await new Promise((r) => setTimeout(r, 0));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: SECOND });
    expect(await createTripsRepo(db).get(NATIVE)).toMatchObject({ status: 'pending' });
    expect(pushed.map((r) => [r.clientTripId, r.leg])).toEqual([
      [NATIVE, 0],
      [SECOND, 0],
    ]);
    await h.host.stop({ endOpenTrip: false });
  });
});

test('a drop notice from before is left alone by a refused Start', async () => {
  await writeDropNotice(db, { clientTripId: 'x', cause: 'stopped', reason: 'no_movement', at: 1 });
  const h = build({ permissions: async () => ({ location: 'denied' }) });
  await h.host.boot();
  await h.host.start();
  expect(await readDropNotice(db)).not.toBeNull();
});

describe('iOS: a Start that cannot be refused by a step beside it (plan decision 8)', () => {
  /** An older native build: `startWaiting` answers `{ ok, waitUntil }` alone and waits in a manual candidate of its own. */
  function legacyNative(h: I): { cancelled: () => boolean } {
    let candidate = false;
    let cancelled = false;
    const realState = h.detect.getState.bind(h.detect);
    const realCancel = h.detect.cancelWaiting.bind(h.detect);
    h.detect.startWaiting = async () => {
      h.detect.calls.push('startWaiting');
      candidate = true;
      return { ok: true, waitUntil: clock + WAIT_TOTAL_MS, driveId: null, startedAt: null };
    };
    h.detect.getState = async () => {
      const s = await realState();
      return candidate ? { ...s, state: 'candidate', origin: 'manual' } : s;
    };
    h.detect.cancelWaiting = async () => {
      if (candidate) cancelled = true;
      candidate = false;
      return realCancel();
    };
    // While Using, as the Start card asks for (native's plain capture needs it).
    h.source.setState({ location: 'whenInUse' });
    return { cancelled: () => cancelled };
  }

  /** Rows of the plain capture (no journal `seq`), through the fake capture. */
  async function feedPlain(h: I, list: readonly FeatureRow[]): Promise<void> {
    await feed(h, list);
  }

  const moving = (n: number, t0: number) => rows(n, { t0, speedMps: 15 });

  test('an older native build (the 2-key answer): its own wait is cancelled, a plain capture records the drive from the tap, waiting; it reaches driving speed, and End stores it and stops the capture', async () => {
    const h = buildIos();
    const legacy = legacyNative(h);
    await h.host.boot();
    expect(await h.host.start()).toEqual({ ok: true, waiting: true });
    expect(legacy.cancelled()).toBe(true);
    expect(h.source.calls).toContain('startCapture:mounted');
    expect(h.host.captureActive()).toBe(true);
    const id = h.host.snapshot().clientTripId!;
    expect(id).toBe(uuid(1));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', origin: 'manual', startedAt: T0, waiting: { since: T0, phase: 'waiting' } });
    expect(await createTripsRepo(db).get(id)).toMatchObject({ status: 'recording', origin: 'manual', started_at: T0 });
    expect(h.display.log[0]).toMatch(/^start /);
    // A touch moves the wait on here; native has no wait of its own to move.
    h.host.touchWaiting();
    expect(h.host.snapshot().waiting).toMatchObject({ since: T0, phase: 'waiting' });
    expect(h.detect.calls).not.toContain('extendWaiting');
    // The capture's rows (no `seq`) reach the drive, and driving speed ends the wait.
    await feedPlain(h, moving(200, T0 + 1000));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', waiting: null, lastRowTs: T0 + 200_000 });
    clock = T0 + 201_000;
    expect(await h.host.end()).toEqual({ clientTripId: id, dropped: null });
    await h.host.settled();
    expect(h.source.calls.at(-1)).toBe('stopCapture');
    expect(h.host.captureActive()).toBe(false);
    expect(await createTripsRepo(db).get(id)).toMatchObject({ status: 'pending' });
    await h.host.stop({ endOpenTrip: false });
  });

  test('a plain-capture drive: Cancel while it waits ends it unsaved and stops the capture; "Not driving?" later stops the capture and never tells native (no detector drive)', async () => {
    const h = buildIos();
    legacyNative(h);
    await h.host.boot();
    await h.host.start();
    await h.host.cancelWaiting();
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', lastFinalized: { dropped: expect.any(String) } });
    expect(h.source.calls.at(-1)).toBe('stopCapture');
    expect(await tripCount()).toBe(0);

    clock = T0 + 100_000;
    expect(await h.host.start()).toEqual({ ok: true, waiting: true });
    await feedPlain(h, moving(20, T0 + 101_000));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', waiting: null, notDrivingAvailable: true });
    expect(await h.host.cancelDrive()).toBe(true);
    await h.host.settled();
    expect(h.detect.calls).not.toContain('notDriving');
    expect(h.source.calls.at(-1)).toBe('stopCapture');
    expect(h.host.captureActive()).toBe(false);
    expect(await tripCount()).toBe(0);
    await h.host.stop({ endOpenTrip: false });
  });

  test('startWaiting rejects (an answer that could not be read) while native did open its manual drive: that drive is taken in, journaled, no capture of ours', async () => {
    const h = buildIos();
    const real = h.detect.startWaiting.bind(h.detect);
    h.detect.startWaiting = async () => {
      await real();
      throw new Error('DriveDetect.startWaiting: invalid result');
    };
    await h.host.boot();
    clock = T0 + 5_000;
    expect(await h.host.start()).toEqual({ ok: true, waiting: true });
    const native = h.detect.snapshot;
    expect(native).toMatchObject({ state: 'recording', origin: 'manual' });
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: native.driveId, origin: 'manual', startedAt: T0 + 5_000, waiting: { since: T0 + 5_000 } });
    expect(h.source.calls).not.toContain('startCapture:mounted');
    expect(h.detect.calls).not.toContain('cancelWaiting');
    expect(await createSettingsRepo(db).get(JOURNAL_LINK_KEY)).toEqual({ driveId: native.driveId, clientTripId: native.driveId });
    expect(h.errors.some((e) => e.startsWith('startWaiting:'))).toBe(true);
    // Its rows follow live, as for any journaled Start.
    await feedIos(h, rows(3, { t0: T0 + 6_000, speedMps: 0 }));
    expect(h.host.snapshot().lastRowTs).toBe(T0 + 8_000);
    await h.host.stop({ endOpenTrip: false });
  });

  test('startWaiting rejects with nothing opened (no such method on that build), or answers unavailable: a plain capture records the drive', async () => {
    for (const answer of ['throw', 'unavailable'] as const) {
      const h = buildIos();
      h.detect.startWaiting = async () => {
        if (answer === 'throw') throw new TypeError('native.startWaiting is not a function');
        return { ok: false, reason: 'unavailable' };
      };
      h.source.setState({ location: 'whenInUse' });
      await h.host.boot();
      expect(await h.host.start()).toEqual({ ok: true, waiting: true });
      expect(h.source.calls).toContain('startCapture:mounted');
      expect(h.host.snapshot()).toMatchObject({ status: 'recording', origin: 'manual', waiting: { phase: 'waiting' } });
      await feedPlain(h, moving(3, T0 + 1000));
      expect(h.host.snapshot().lastRowTs).toBe(T0 + 3_000);
      await h.host.stop({ endOpenTrip: true });
    }
  });

  test('the plain fallback is refused when the capture does not really run (the detector’s own sensing holds the sensors), with nothing left open', async () => {
    const h = buildIos();
    h.detect.startWaiting = async () => ({ ok: false, reason: 'unavailable' });
    // iOS answers the start without capturing anything.
    h.source.setState({ location: 'whenInUse' });
    h.source.startCapture = async () => {};
    await h.host.boot();
    expect(await h.host.start()).toEqual({ ok: false, reason: 'error' });
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', waiting: null });
    expect(h.host.captureActive()).toBe(false);
    expect(await tripCount()).toBe(0);
    expect(h.errors).toContain('startCapture: the Start fallback capture is not running');
    await h.host.stop({ endOpenTrip: false });
  });

  test('every real refusal is kept: native’s permission and busy, a native drive recording that this tap did not open, a capture without permission', async () => {
    const p = buildIos();
    p.detect.startWaiting = async () => ({ ok: false, reason: 'permission' });
    await p.host.boot();
    expect(await p.host.start()).toEqual({ ok: false, reason: 'permission' });
    expect(p.source.calls).not.toContain('startCapture:mounted');
    await p.host.stop({ endOpenTrip: false });

    const b = buildIos();
    b.detect.startWaiting = async () => ({ ok: false, reason: 'busy' });
    await b.host.boot();
    expect(await b.host.start()).toEqual({ ok: false, reason: 'busy' });
    await b.host.stop({ endOpenTrip: false });

    // The answer is lost and native records an automatic drive: that is a drive already running.
    const a = buildIos();
    await a.host.boot();
    const realState = a.detect.getState.bind(a.detect);
    a.detect.startWaiting = async () => {
      throw new Error('bridge');
    };
    a.detect.getState = async () => ({ ...(await realState()), state: 'recording', origin: 'auto', driveId: NATIVE, startedAt: T0 });
    expect(await a.host.start()).toEqual({ ok: false, reason: 'busy' });
    expect(a.source.calls).not.toContain('startCapture:mounted');
    expect(a.host.snapshot().status).toBe('idle');
    await a.host.stop({ endOpenTrip: false });

    // The plain fallback's capture refused for want of location.
    const l = buildIos();
    l.detect.startWaiting = async () => ({ ok: false, reason: 'unavailable' });
    l.source.setState({ location: 'none' });
    await l.host.boot();
    expect(await l.host.start()).toEqual({ ok: false, reason: 'permission' });
    await l.host.stop({ endOpenTrip: false });
  });

  test('a step beside the drive that throws never refuses the start: the cached position, the display and the permissions read (iOS and Android)', async () => {
    const throwingDisplay = (): DriveDisplay => ({
      ...fakeDisplay(),
      start: () => {
        throw new Error('display gone');
      },
      update: () => {
        throw new Error('display gone');
      },
    });
    const over: Over = {
      lastPosition: () => {
        throw new Error('no location module');
      },
      permissions: async () => {
        throw new Error('permissions module');
      },
      display: throwingDisplay(),
    };
    const i = buildIos(over);
    await i.host.boot();
    expect(await i.host.start()).toEqual({ ok: true, waiting: true });
    expect(i.host.snapshot()).toMatchObject({ status: 'recording', origin: 'manual', waiting: { phase: 'waiting' } });
    expect(i.errors).toEqual(expect.arrayContaining(['permissions: permissions module', 'lastPosition: no location module', 'display: display gone']));
    // The wait's timer runs: the sheet comes at 2:00.
    expect(i.scheduler.delays()).toContain(WAIT_POPUP_MS);
    await feedIos(i, rows(3, { t0: T0 + 1000, speedMps: 0 }));
    expect(i.host.snapshot().lastRowTs).toBe(T0 + 3_000);
    await i.host.stop({ endOpenTrip: true });

    const a = build({ ...over, display: throwingDisplay() });
    await a.host.boot();
    expect(await a.host.start()).toEqual({ ok: true, waiting: true });
    expect(a.host.snapshot()).toMatchObject({ status: 'recording', origin: 'manual' });
    await a.host.stop({ endOpenTrip: true });
  });

  test('Android: a capture refused for want of location is a permission refusal; any other failure an error', async () => {
    const l = build();
    l.source.setState({ location: 'none' });
    await l.host.boot();
    expect(await l.host.start()).toEqual({ ok: false, reason: 'permission' });
    const e = build();
    e.source.startCapture = async () => {
      throw new Error('service');
    };
    await e.host.boot();
    expect(await e.host.start()).toEqual({ ok: false, reason: 'error' });
    expect(e.host.snapshot().status).toBe('idle');
  });
});

describe('iOS: the push-to-start once the confirming rows are in (plan decision 4)', () => {
  /** Limits unknown for the first `n` lookups, then 35 mph posted. */
  function lateLimits(n: number): SpeedLimitClient {
    const base = fakeLimits();
    let calls = 0;
    const unknown: LimitSample = { limitMps: null, source: 'unknown', matchConfidence: 0, parallelRoads: false };
    // Replayed rows read the stored tiles (`lookupStored`), live ones `lookup`: the first `n` of either know nothing.
    return {
      ...base,
      lookup: (...args: Parameters<SpeedLimitClient['lookup']>) => ((calls += 1) <= n ? unknown : base.lookup(...args)),
      lookupStored: async (...args: Parameters<SpeedLimitClient['lookupStored']>) => ((calls += 1) <= n ? unknown : base.lookupStored(...args)),
    } as SpeedLimitClient;
  }

  function pushes(answers: (boolean | PushToStartOutcome)[] = []) {
    const pushed: PushToStartRequest[] = [];
    return {
      pushed,
      pushToStart: async (req: PushToStartRequest) => {
        pushed.push(req);
        return answers.length > 0 ? answers.shift()! : true;
      },
    };
  }

  async function behind(over: Over = {}) {
    const h = buildIos(over, { appState: 'background' });
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    return h;
  }

  const flush = async (h: I) => {
    await new Promise((r) => setTimeout(r, 0));
    await h.host.settled();
    await new Promise((r) => setTimeout(r, 0));
  };

  test('it goes after the journal’s rows are drained, carrying the drive’s speed and limit (34 mph on a 35)', async () => {
    const p = pushes();
    const h = await behind({ pushToStart: p.pushToStart });
    await confirm(h, rows(30, { speedMps: 15 }));
    await flush(h);
    expect(p.pushed).toHaveLength(1);
    expect(p.pushed[0]).toMatchObject({ clientTripId: NATIVE, leg: 0, startedAt: T0, state: { speed: 34, limit: 35, unit: 'mph', weatherKind: null } });
    // exactly the server's strict contract (live-activity-start): no limit step, no drive start in the state
    expect(Object.keys(p.pushed[0]!.state).sort()).toEqual(
      ['accent', 'limit', 'notDrivingAvailable', 'skyLow', 'skyMid', 'skyTop', 'speed', 'speedTint', 'speeding', 'unit', 'weatherKind', 'weatherText']
    );
    expect(h.scheduler.delays()).not.toContain(PUSH_START_WAIT_MS);
    await h.host.stop({ endOpenTrip: false });
  });

  test('it waits up to 1.5 s for a limit: the next live row bringing it sends at once; none by then sends without it', async () => {
    const p = pushes();
    const h = await behind({ pushToStart: p.pushToStart, limits: lateLimits(30) });
    await confirm(h, rows(30, { speedMps: 15 }));
    await flush(h);
    expect(p.pushed).toHaveLength(0);
    expect(h.scheduler.delays()).toContain(PUSH_START_WAIT_MS);
    await feedIos(h, rows(1, { t0: T0 + 30_000, speedMps: 15 }));
    await flush(h);
    expect(p.pushed).toHaveLength(1);
    expect(p.pushed[0]!.state).toMatchObject({ speed: 34, limit: 35 });
    await h.host.stop({ endOpenTrip: false });

    const q = pushes();
    const g = await behind({ pushToStart: q.pushToStart, limits: lateLimits(1_000) });
    await confirm(g, rows(30, { speedMps: 15 }));
    await flush(g);
    expect(q.pushed).toHaveLength(0);
    clock += PUSH_START_WAIT_MS;
    g.scheduler.fire();
    await flush(g);
    expect(q.pushed).toHaveLength(1);
    expect(q.pushed[0]!.state).toMatchObject({ speed: 34, limit: null });
    await g.host.stop({ endOpenTrip: false });
  });

  test.each(['no_token', 'unconfigured', 'duplicate', 'rate_limited'])('the expected answer %s is not reported as an error and not asked again', async (reason) => {
    const p = pushes([{ sent: false, reason, detail: null, retryable: false }]);
    const h = await behind({ pushToStart: p.pushToStart });
    await confirm(h, rows(30, { speedMps: 15 }));
    await flush(h);
    expect(p.pushed).toHaveLength(1);
    expect(h.errors.filter((e) => e.startsWith('pushToStart'))).toEqual([]);
    expect(h.scheduler.delays()).not.toContain(PUSH_START_RETRY_MS);
    await h.host.stop({ endOpenTrip: false });
  });

  test('a failure a retry may fix is reported with its reason and asked once more after 30 s; a final one is not; one already running asks nothing', async () => {
    const p = pushes([{ sent: false, reason: 'timeout', detail: null, retryable: true }, { sent: false, reason: 'apns_error', detail: 'TooManyRequests', retryable: true }]);
    const h = await behind({ pushToStart: p.pushToStart });
    await confirm(h, rows(30, { speedMps: 15 }));
    await flush(h);
    expect(p.pushed).toHaveLength(1);
    expect(h.errors).toContain('pushToStart: push-to-start not sent: timeout; asking again in 30 s');
    expect(h.scheduler.delays()).toContain(PUSH_START_RETRY_MS);
    // Rows meanwhile do not ask early.
    await feedIos(h, rows(2, { t0: T0 + 30_000, speedMps: 15 }));
    await flush(h);
    expect(p.pushed).toHaveLength(1);
    clock = T0 + 62_000;
    h.scheduler.fire();
    await flush(h);
    expect(p.pushed).toHaveLength(2);
    expect(p.pushed[1]).toMatchObject({ clientTripId: NATIVE, leg: 0, state: { speed: 34, limit: 35 } });
    // Only once.
    expect(h.errors).toContain('pushToStart: push-to-start not sent: apns_error (TooManyRequests)');
    expect(h.scheduler.delays()).not.toContain(PUSH_START_RETRY_MS);
    h.scheduler.fire();
    await flush(h);
    expect(p.pushed).toHaveLength(2);
    await h.host.stop({ endOpenTrip: false });

    const f = pushes([{ sent: false, reason: 'unconfigured', detail: null, retryable: false }]);
    const g = await behind({ pushToStart: f.pushToStart });
    await confirm(g, rows(30, { speedMps: 15 }));
    await flush(g);
    // The server's ordinary answer: final, and not filed as an error.
    expect(g.errors.filter((e) => e.startsWith('pushToStart'))).toEqual([]);
    expect(g.scheduler.delays()).not.toContain(PUSH_START_RETRY_MS);
    await g.host.stop({ endOpenTrip: false });

    // A bare false (an outcome without its reason) is asked once more too.
    const b = pushes([false]);
    const k = await behind({ pushToStart: b.pushToStart });
    await confirm(k, rows(30, { speedMps: 15 }));
    await flush(k);
    expect(k.scheduler.delays()).toContain(PUSH_START_RETRY_MS);
    await k.host.stop({ endOpenTrip: false });

    const r = pushes();
    const display = fakeDisplay(true);
    const m = await behind({ pushToStart: r.pushToStart, display });
    await confirm(m, rows(30, { speedMps: 15 }));
    await flush(m);
    expect(r.pushed).toEqual([]);
    await m.host.stop({ endOpenTrip: false });
  });

  test('the display hears whether RoadWise is in front: at boot and at every change (inactive counts as behind), before the Live Activity starts on coming to the front', async () => {
    const h = buildIos();
    await h.host.boot();
    expect(h.display.fronts).toEqual([true]);
    h.appState.set('inactive');
    h.appState.set('background');
    expect(h.display.fronts).toEqual([true, false, false]);
    await confirm(h, rows(30, { speedMps: 15 }));
    await flush(h);
    const before = h.display.log.length;
    h.appState.set('active');
    expect(h.display.fronts).toEqual([true, false, false, true]);
    await flush(h);
    expect(h.display.log.slice(before).some((l) => l.startsWith('start'))).toBe(true);
    await h.host.stop({ endOpenTrip: false });
  });

  test('RoadWise coming to the front starts the Live Activity locally and drops a push still waiting or to be asked again', async () => {
    const p = pushes();
    const h = await behind({ pushToStart: p.pushToStart, limits: lateLimits(1_000) });
    await confirm(h, rows(30, { speedMps: 15 }));
    await flush(h);
    expect(p.pushed).toHaveLength(0);
    h.appState.set('active');
    await flush(h);
    expect(h.display.log.some((l) => l.startsWith('start'))).toBe(true);
    clock += PUSH_START_WAIT_MS;
    h.scheduler.fire();
    await flush(h);
    expect(p.pushed).toHaveLength(0);
    await h.host.stop({ endOpenTrip: false });

    const q = pushes([{ sent: false, reason: 'network', detail: null, retryable: true }]);
    const g = await behind({ pushToStart: q.pushToStart });
    await confirm(g, rows(30, { speedMps: 15 }));
    await flush(g);
    expect(q.pushed).toHaveLength(1);
    g.appState.set('active');
    await flush(g);
    clock += PUSH_START_RETRY_MS;
    g.scheduler.fire();
    await flush(g);
    expect(q.pushed).toHaveLength(1);
    await g.host.stop({ endOpenTrip: false });
  });

  test('a drive that ends before its push went asks nothing more', async () => {
    const p = pushes();
    const h = await behind({ pushToStart: p.pushToStart, limits: lateLimits(1_000) });
    await confirm(h, rows(30, { speedMps: 15 }));
    await flush(h);
    clock = T0 + 31_000;
    await h.host.end();
    clock += PUSH_START_WAIT_MS;
    h.scheduler.fire();
    await flush(h);
    expect(p.pushed).toEqual([]);
    await h.host.stop({ endOpenTrip: false });
  });
});

describe('Android with a drive detector: its paths by capability, the push-to-start by platform (WP01)', () => {
  const flush = async (h: Pick<I, 'host'>) => {
    await new Promise((r) => setTimeout(r, 0));
    await h.host.settled();
    await new Promise((r) => setTimeout(r, 0));
  };

  async function autoBehind(platform: 'ios' | 'android', pushed: PushToStartRequest[]) {
    const h = buildIos({ pushToStart: async (req) => (pushed.push(req), true) }, { appState: 'background', platform });
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(30, { speedMps: 15 }));
    await flush(h);
    return h;
  }

  test('a drive that opens behind starts the drive notification itself and never asks the server for a push-to-start', async () => {
    const pushed: PushToStartRequest[] = [];
    const h = await autoBehind('android', pushed);
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: NATIVE });
    expect(h.display.log[0]).toMatch(/^start /);
    expect(pushed).toEqual([]);
    expect(h.scheduler.delays()).not.toContain(PUSH_START_WAIT_MS);
    await h.host.stop({ endOpenTrip: false });
  });

  test('the same drive on iOS: no local start behind, the server is asked once (unchanged)', async () => {
    const pushed: PushToStartRequest[] = [];
    const h = await autoBehind('ios', pushed);
    expect(h.display.log.filter((l) => l.startsWith('start'))).toEqual([]);
    expect(pushed).toHaveLength(1);
    await h.host.stop({ endOpenTrip: false });
  });

  test('iOS without a detector (Expo Go, an older build): a Start-card drive behind still starts its display, never a push', async () => {
    const pushed: PushToStartRequest[] = [];
    const h = build({ platform: 'ios', pushToStart: async (req) => (pushed.push(req), true) });
    await h.host.boot();
    h.appState.set('background');
    await drive(h, rows(20, { speedMps: 15 }));
    await flush(h);
    expect(h.host.snapshot().status).toBe('recording');
    expect(h.display.log[0]).toMatch(/^start /);
    expect(pushed).toEqual([]);
    await h.host.stop({ endOpenTrip: false });
  });

  test('"Not driving?" goes to native (no stopCapture), as on iOS', async () => {
    const h = buildIos({}, { platform: 'android' });
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(60, { speedMps: 15 }));
    expect(await h.host.cancelDrive()).toBe(true);
    await h.host.settled();
    expect(h.detect.calls).toContain('notDriving');
    expect(h.source.calls).not.toContain('stopCapture');
    expect(await createTripsRepo(db).get(NATIVE)).toBeNull();
    await h.host.stop({ endOpenTrip: false });
  });

  test('the Start card opens the drive through the detector (startWaiting), not a plain capture', async () => {
    const h = buildIos({}, { platform: 'android' });
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    expect(await h.host.start()).toEqual({ ok: true, waiting: true });
    expect(h.detect.calls).toContain('startWaiting');
    expect(h.source.calls).not.toContain('startCapture:mounted');
    await h.host.stop({ endOpenTrip: false });
  });

  test("an automatic end (the car link's) tells native it was automatic, so its stopCapture sends 'auto'", async () => {
    const h = buildIos({}, { platform: 'android' });
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(40, { speedMps: 15 }));
    const parked = rows(30, { t0: T0 + 40_000, speedMps: 0 });
    await feedIos(h, parked.slice(0, 5));
    h.detect.setCarGoneSince(T0 + 45_000);
    await feedIos(h, parked.slice(5, 20));
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', lastFinalized: { clientTripId: NATIVE, endCause: 'stopped' } });
    expect(h.source.captureEnds.at(-1)).toMatchObject({ automatic: true });
    await h.host.stop({ endOpenTrip: false });
  });

  // WP03a: the Android DriveDetect build has no car link yet (no `carLinkState`, so `carLinkAvailable` is false).
  test('the Start card on Android: a journaled drive at the tap, a touch moves native’s wait, rows live with their seq (a missed one read from the journal, a repeat dropped); Cancel ends it unsaved and its journal goes', async () => {
    const h = buildIos({}, { platform: 'android', carLinkAvailable: false });
    await h.host.boot();
    expect(h.detect.carLinkAvailable).toBe(false);
    expect(await h.host.start()).toEqual({ ok: true, waiting: true });
    const id = h.host.snapshot().clientTripId!;
    expect(h.detect.snapshot).toMatchObject({ state: 'recording', origin: 'manual', driveId: id, waitUntil: T0 + WAIT_TOTAL_MS });
    expect(h.source.calls).not.toContain('startCapture:mounted');
    expect(h.display.log[0]).toMatch(/^start /);
    clock = T0 + 60_000;
    h.host.touchWaiting();
    await h.host.settled();
    expect(h.detect.snapshot.waitUntil).toBe(T0 + 60_000 + WAIT_TOTAL_MS);
    const parked = rows(5, { t0: T0 + 61_000, speedMps: 0 });
    await feedIos(h, parked.slice(0, 2));
    h.link.lossy = true;
    h.detect.emitRows(journalRows(parked.slice(2, 4)));
    h.link.lossy = false;
    clock = T0 + 66_000;
    h.detect.emitRows(journalRows(parked.slice(4)));
    await h.host.settled();
    expect(h.detect.calls.some((c) => c.startsWith(`readRows:${id}:2:`))).toBe(true);
    expect(h.host.snapshot().lastRowTs).toBe(T0 + 65_000);
    h.source.emit('row', { ...parked[0]!, seq: 1, ts: T0 + 70_000 } as never);
    await h.host.settled();
    expect(h.host.snapshot().lastRowTs).toBe(T0 + 65_000);
    await h.host.cancelWaiting();
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', waiting: null, lastFinalized: { clientTripId: id, ok: true, dropped: 'no_movement' } });
    expect(h.source.calls).toContain('stopCapture');
    expect(h.detect.journal.has(id)).toBe(false);
    await h.host.stop({ endOpenTrip: true });
  });

  test('Android: a drive the last process left open is taken in by the next boot (the headless one) from its journal, its rows going on past the resume’s gap; native’s safety stop ends it', async () => {
    const pre = buildIos({}, { platform: 'android', carLinkAvailable: false });
    await pre.host.boot();
    await pre.host.start();
    const id = pre.host.snapshot().clientTripId!;
    const all = rows(130, { t0: T0 + 1_000, speedMps: 15 });
    await feedIos(pre, all.slice(0, 120));
    expect(pre.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: id, waiting: null, lastRowTs: T0 + 120_000 });
    // The process dies (JS with it); native resumes the drive from its journal in the next one.
    await pre.host.stop({ endOpenTrip: false });
    clock = T0 + 122_000;
    // The gap reserves the seqs 1,000 past the journal's highest (resumeSeq).
    expect(pre.detect.relaunch()).toBe(1_120);
    const h = buildIos({ detect: pre.detect as DriveDetectApi, source: pre.source, platform: 'android' });
    await h.host.boot();
    await h.host.settled();
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: id, origin: 'manual' });
    await feedIos({ ...h, detect: pre.detect }, all.slice(120));
    expect(h.host.snapshot().lastRowTs).toBe(T0 + 130_000);
    clock = T0 + 200_000;
    pre.detect.endFor('walking', clock);
    await new Promise((r) => setTimeout(r, 0));
    await h.host.untilIdle();
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', lastFinalized: { clientTripId: id, ok: true, dropped: null } });
    expect(await createTripsRepo(db).get(id)).toMatchObject({ origin: 'manual' });
    await h.host.stop({ endOpenTrip: false });
  });
});

describe('the speed and limit pipeline beside the rows (plan decision 6)', () => {
  test('native’s listeners are attached before the boot’s own work runs, so a live speed during the journal drain reaches the drive; events native held still queue behind the boot', async () => {
    const pre = buildIos();
    await pre.detect.setArmed(true, 'user-1');
    pre.detect.wake();
    clock = T0 + 41_000;
    pre.detect.confirm({ driveId: uuid(80), startedAt: T0, rows: journalRows(rows(40, { speedMps: 15 })) });
    const h = buildIos({ detect: pre.detect as DriveDetectApi, source: pre.source, platform: 'ios' });
    const seen: number[] = [];
    // (buildIos hands back its own fakes: the host here runs on pre's.)
    const getState = pre.source.getState.bind(pre.source);
    pre.source.getState = async () => {
      seen.push(pre.source.listenerCount('speed'));
      return getState();
    };
    const readRows = pre.detect.readRows.bind(pre.detect);
    let emitted = false;
    pre.detect.readRows = async (id, after, limit) => {
      if (!emitted) {
        emitted = true;
        pre.source.emit('speed', { ts: T0 + 40_500, speed: 20, speedAcc: 0.5, hAcc: 5, ageMs: 0 } as never);
      }
      return readRows(id, after, limit);
    };
    await h.host.boot();
    await h.host.settled();
    expect(seen[0]).toBe(1);
    expect(emitted).toBe(true);
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: uuid(80), lastRowTs: T0 + 39_000, speedAt: T0 + 40_500 });
    await h.host.stop({ endOpenTrip: false });
  });

  test('iPhone: a speed is timed at its fix (never later than now); Android: at arrival less its age', async () => {
    const h = buildIos({ platform: 'ios' });
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(30, { speedMps: 15 }));
    clock = T0 + 32_000;
    h.source.emit('speed', { ts: T0 + 31_000, speed: 15, speedAcc: 0.5, hAcc: 5, ageMs: 4_000 } as never);
    expect(h.host.snapshot().speedAt).toBe(T0 + 31_000);
    h.source.emit('speed', { ts: T0 + 40_000, speed: 15, speedAcc: 0.5, hAcc: 5, ageMs: 0 } as never);
    expect(h.host.snapshot().speedAt).toBe(T0 + 32_000);
    await h.host.stop({ endOpenTrip: false });

    const a = build({ platform: 'android' });
    await a.host.boot();
    await drive(a, rows(20, { speedMps: 15 }));
    clock = T0 + 25_000;
    a.source.emit('speed', { ts: T0 + 24_000, speed: 15, speedAcc: 0.5, hAcc: 5, ageMs: 500 } as never);
    expect(a.host.snapshot().speedAt).toBe(T0 + 24_500);
    await a.host.stop({ endOpenTrip: true });
  });

  test('a gap filled from the journal yields the JS thread between pages', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(10, { speedMps: 15 }));
    // 700 rows journaled while JS missed them live, then one arrives.
    const missed = rows(701, { t0: T0 + 10_000, speedMps: 15 }).map((r) => ({ ...r, lng: r.lng + (10 * 15) / M_PER_DEG_LNG }));
    h.link.lossy = true;
    h.detect.emitRows(journalRows(missed.slice(0, 700)));
    h.link.lossy = false;
    let ticked = false;
    const at: boolean[] = [];
    const readRows = h.detect.readRows.bind(h.detect);
    h.detect.readRows = async (id, after, limit) => {
      at.push(ticked);
      return readRows(id, after, limit);
    };
    setTimeout(() => {
      ticked = true;
    }, 0);
    clock = missed.at(-1)!.ts + 1000;
    h.detect.emitRows(journalRows(missed.slice(700)));
    await h.host.settled();
    expect(h.host.snapshot().lastRowTs).toBe(missed.at(-1)!.ts);
    expect(at.length).toBeGreaterThan(2);
    expect(at[0]).toBe(false);
    expect(at.slice(1).every(Boolean)).toBe(true);
    await h.host.stop({ endOpenTrip: false });
  });

  test('replayed rows never take the trip’s first tile batch: it is asked for where the first live row is', async () => {
    const limits = fakeLimits();
    const h = buildIos({ limits });
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(30, { speedMps: 15 }));
    expect(limits.startTrip).not.toHaveBeenCalled();
    const live = rows(31, { speedMps: 15 }).slice(30);
    await feedIos(h, live);
    expect(limits.startTrip).toHaveBeenCalledTimes(1);
    const [lat, lng, course] = (limits.startTrip as jest.Mock).mock.calls[0] as [number, number, number];
    expect(lat).toBeCloseTo(live[0]!.lat, 5);
    expect(lng).toBeCloseTo(live[0]!.lng, 5);
    expect(course).toBe(live[0]!.course);
    await h.host.stop({ endOpenTrip: false });
  });

  test('a start CoreMotion dates before the end of the phone’s last stored drive begins at that end, so the two never overlap', async () => {
    await createTripsRepo(db).insert({ client_trip_id: uuid(9), started_at: T0 - 600_000, tz: TZ, status: 'pending', ended_at: T0 - 30_000 }, T0 - 30_000);
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    // The car's motion dated 90 s before the first row: 60 s inside the drive before.
    await confirm(h, rows(30, { speedMps: 15 }), { startedAt: T0 - 90_000, startSource: 'motion' });
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: NATIVE, startedAt: T0 - 30_000 });
    expect((await createTripsRepo(db).get(NATIVE))!.started_at).toBe(T0 - 30_000);
    await h.host.stop({ endOpenTrip: false });
  });

  test('with a later drive already stored (an older journal taken in late), the start still begins at the end of the drive just before', async () => {
    await createTripsRepo(db).insert({ client_trip_id: uuid(9), started_at: T0 - 600_000, tz: TZ, status: 'pending', ended_at: T0 - 30_000 }, T0 - 30_000);
    await createTripsRepo(db).insert({ client_trip_id: uuid(8), started_at: T0 + 100_000, tz: TZ, status: 'pending', ended_at: T0 + 200_000 }, T0);
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(30, { speedMps: 15 }), { startedAt: T0 - 90_000, startSource: 'motion' });
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: NATIVE, startedAt: T0 - 30_000 });
    await h.host.stop({ endOpenTrip: false });
  });

  test('a stored drive that ends after this one was confirmed (not the drive before it) leaves the start alone', async () => {
    await createTripsRepo(db).insert({ client_trip_id: uuid(9), started_at: T0 + 100_000, tz: TZ, status: 'pending', ended_at: T0 + 200_000 }, T0);
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(30, { speedMps: 15 }), { startedAt: T0 - 60_000, startSource: 'motion' });
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: NATIVE, startedAt: T0 - 60_000 });
    await h.host.stop({ endOpenTrip: false });
  });

  test('the DashPal is told which rows are replayed (the confirmation journal) and which are live', async () => {
    const seen: { ts: number; replay: boolean }[] = [];
    const dashcam: DriveHostDashcam = {
      row: (r, drive) => void seen.push({ ts: r.ts, replay: drive.replay }),
      adopt: async () => {},
      beforeFinalize: async () => {},
    };
    const h = buildIos({ dashcam });
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(30, { speedMps: 15 }));
    await feedIos(h, rows(31, { speedMps: 15 }).slice(30));
    expect(seen.filter((s) => s.replay).map((s) => s.ts)).toEqual(rows(30).map((r) => r.ts));
    expect(seen.filter((s) => !s.replay).map((s) => s.ts)).toEqual([T0 + 30_000]);
    await h.host.stop({ endOpenTrip: false });
  });

  test('the end of a kept drive is on its outcome (for the recap’s age rule); none for one not kept', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(60, { speedMps: 15 }));
    clock = T0 + 61_000;
    await h.host.end();
    const trip = (await createTripsRepo(db).get(NATIVE))!;
    expect(trip.ended_at).not.toBeNull();
    expect(h.host.snapshot().lastFinalized).toMatchObject({ clientTripId: NATIVE, ok: true, dropped: null, endedAt: trip.ended_at });
    await h.host.stop({ endOpenTrip: false });

    const d = build();
    await d.host.boot();
    await d.host.start();
    await d.host.cancelWaiting();
    expect(d.host.snapshot().lastFinalized).toMatchObject({ ok: true, dropped: expect.any(String), endedAt: null });
  });
});

describe('the recap notification with the real host (plan decision 3)', () => {
  function recapPort() {
    const scheduled: SummaryRequest[] = [];
    const port: SummaryNotificationPort = {
      permissionGranted: async () => true,
      schedule: async (r) => void scheduled.push(r),
      scheduled: async () => scheduled.map((r) => r.identifier),
      cancel: async () => {},
    };
    return { port, scheduled };
  }

  /** A first process: native records and ends a drive (60 s moving, then parked), with no JS. */
  function endedWithoutJs(id: string): I {
    const pre = buildIos();
    void pre.detect.setArmed(true, 'user-1');
    pre.detect.wake();
    const moving = rows(60, { speedMps: 15 });
    const parked = rows(30, { t0: T0 + 60_000, speedMps: 0 }).map((r) => ({ ...r, lng: moving.at(-1)!.lng }));
    clock = T0 + 91_000;
    pre.detect.confirm({ driveId: id, startedAt: T0, rows: journalRows([...moving, ...parked]) });
    pre.detect.endFor('still', clock);
    return pre;
  }

  test('attached before the boot, a drive native ended while no process ran posts its recap when it ended within 2 h; one stored hours later does not', async () => {
    for (const [launchAt, posts] of [
      [T0 + 10 * 60_000, true],
      [T0 + 3 * 60 * 60_000, false],
    ] as const) {
      const id = uuid(posts ? 95 : 96);
      const pre = endedWithoutJs(id);
      clock = launchAt;
      const h = buildIos({ detect: pre.detect as DriveDetectApi, source: pre.source }, { appState: 'background' });
      const { port, scheduled } = recapPort();
      const n = attachSummaryNotifier(h.host, { port, appState: h.appState, now: () => clock });
      await h.host.boot();
      await h.host.settled();
      await n.settled();
      expect(await createTripsRepo(db).get(id)).toMatchObject({ status: 'pending', ended_at: T0 + 60_000 });
      expect(scheduled.map((r) => r.url)).toEqual(posts ? [`/drives/${id}?fresh=1`] : []);
      n.detach();
      await h.host.stop({ endOpenTrip: false });
    }
  });

  test('an automatic drive that native ends with RoadWise behind posts its recap, which opens the fresh recap', async () => {
    const h = buildIos({}, { appState: 'background' });
    const { port, scheduled } = recapPort();
    const n = attachSummaryNotifier(h.host, { port, appState: h.appState, now: () => clock });
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    const parkedLng = START.lng + (59 * 15) / M_PER_DEG_LNG;
    await confirm(h, [...rows(60, { speedMps: 15 }), ...rows(30, { t0: T0 + 60_000, speedMps: 0 }).map((r) => ({ ...r, lng: parkedLng }))]);
    expect(scheduled).toEqual([]);
    clock = T0 + 95_000;
    h.detect.endFor('walking', T0 + 95_000);
    await new Promise((r) => setTimeout(r, 0));
    await h.host.untilIdle();
    await n.settled();
    expect(scheduled).toEqual([expect.objectContaining({ identifier: `drive-summary:${NATIVE}`, url: `/drives/${NATIVE}?fresh=1`, title: 'Your drive recap is ready' })]);
    n.detach();
    await h.host.stop({ endOpenTrip: false });
  });
});

describe('iOS: the car-link end (round 11)', () => {
  test("native's car-link 'gone since' ends the drive 10 s on with the car stopped, cut at the last movement; native hears it was automatic", async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(40, { speedMps: 15 }));
    expect(h.host.snapshot()).toMatchObject({ status: 'recording', clientTripId: NATIVE });
    const parked = rows(30, { t0: T0 + 40_000, speedMps: 0 });
    await feedIos(h, parked.slice(0, 5));
    h.detect.setCarGoneSince(T0 + 45_000);
    // The row at T0 + 54 s ends at T0 + 55 s: 10 s after the link went.
    await feedIos(h, parked.slice(5, 14));
    expect(h.host.snapshot().status).toBe('recording');
    await feedIos(h, parked.slice(14, 15));
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', lastFinalized: { clientTripId: NATIVE, endCause: 'stopped' } });
    expect(h.source.captureEnds.at(-1)).toMatchObject({ automatic: true });
    expect((await createTripsRepo(db).get(NATIVE))?.ended_at).toBeLessThanOrEqual(T0 + 40_000);
    await h.host.stop({ endOpenTrip: false });
  });

  test('"Where did I park?": the phone\'s fix nearest the moment the car went is kept for the drive, and is where the car is', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(40, { speedMps: 15 }));
    // Standing, the phone's fix wanders a little each second: each row has its own place.
    const parked = rows(30, { t0: T0 + 40_000, speedMps: 0 }).map((r, i) => ({ ...r, lng: r.lng + i * 1e-5 }));
    await feedIos(h, parked.slice(0, 5));
    h.detect.setCarGoneSince(T0 + 45_000);
    await feedIos(h, parked.slice(5, 15));
    expect(h.host.snapshot()).toMatchObject({ status: 'idle', lastFinalized: { clientTripId: NATIVE } });
    const at = parked[5]!;
    expect(at.ts).toBe(T0 + 45_000);
    expect(await createSettingsRepo(db).get(PARKED_CAR_LEFT_KEY)).toEqual({ driveId: NATIVE, at: T0 + 45_000, lat: at.lat, lng: at.lng, fixAt: at.ts });
    expect(await readParkedSpot(db, true)).toMatchObject({ driveId: NATIVE, lat: at.lat, lng: at.lng });
    await h.host.stop({ endOpenTrip: false });
  });

  test('"Where did I park?": the car (CarPlay) back mid-drive takes the drive\'s disconnect spot away', async () => {
    const h = buildIos();
    await h.host.boot();
    await h.detect.setArmed(true, 'user-1');
    h.detect.wake();
    await confirm(h, rows(40, { speedMps: 15 }));
    const parked = rows(10, { t0: T0 + 40_000, speedMps: 0 });
    await feedIos(h, parked.slice(0, 5));
    h.detect.setCarGoneSince(T0 + 45_000);
    await feedIos(h, parked.slice(5, 6));
    expect(await createSettingsRepo(db).get(PARKED_CAR_LEFT_KEY)).toMatchObject({ driveId: NATIVE });
    h.detect.setCarRoute([{ uid: 'carplay-1', name: 'CarPlay', type: 'carAudio' }]);
    h.detect.setCarGoneSince(null);
    await feedIos(h, parked.slice(6, 8));
    await h.host.settled();
    expect(await createSettingsRepo(db).get(PARKED_CAR_LEFT_KEY)).toBeNull();
    await h.host.stop({ endOpenTrip: false });
  });
});

describe('the road state: weather warnings', () => {
  /** The drive's weather series (Open-Meteo's 15-minute answer at the clock), each step's values from `stepAt` (unix seconds). */
  function seriesFetch(stepAt: (t: number) => StepValues = () => ({})) {
    const asked: string[] = [];
    const fetch: FetchLike = async (url) => {
      asked.push(url);
      return answer(seriesBody(Math.floor(clock / 1000), stepAt));
    };
    return { fetch, asked };
  }
  /** A host whose weather watch asks for the series (the production path) through `fetch`. */
  const buildRoad = (fetch: FetchLike, over: Over = {}) => build({ weather: undefined, weatherFetch: fetch, ...over });
  /** A step boundary 100 s into every drive here (T0 is 100 s before one). */
  const STEP_S = T0 / 1000 + 100;
  /** Rain all along, 0.6 mm a step on a cool day: a wet road (the film full), no heavy rain. */
  const WET: StepValues = { rain: 0.6, weather_code: 61 };
  /** `list` laid end to end along the road east (each fixture call starts back at `START`). */
  const along = (list: readonly FeatureRow[]): FeatureRow[] => {
    let lng = START.lng;
    return list.map((r) => {
      const out = { ...r, lng };
      lng += r.speed / M_PER_DEG_LNG;
      return out;
    });
  };
  const stored = async (id: string): Promise<FeatureRow[]> =>
    (await createSamplesRepo(db).range(id, 0, Number.MAX_SAFE_INTEGER)).map((s) => JSON.parse(s.row_json) as FeatureRow);
  /** Every row the drive took in, as the detectors judged it (the DashPal hook sees each). */
  function rowsSeen(): { dashcam: DriveHostDashcam; seen: FeatureRow[] } {
    const seen: FeatureRow[] = [];
    return { seen, dashcam: { row: (r) => void seen.push(r), adopt: async () => {}, beforeFinalize: async () => {} } };
  }
  const settle = async (h: H) => {
    await new Promise((r) => setTimeout(r, 0));
    await h.host.settled();
  };
  async function freshDb(): Promise<void> {
    db = await createSqlJsDb();
    await migrate(db);
    await createSettingsRepo(db).set('device.lastUserId', 'user-1');
    clock = T0;
    ids = 0;
  }

  /**
   * One drive: 40 s at 34 mph (under the sign), 20 s at 37 mph (over a wet 35's line of 35.7, under
   * the dry 39.8), a 0.33 g brake (over the wet 0.32, under the dry 0.36), then 30 s at 56 mph.
   */
  const judged = (): FeatureRow[] =>
    along([
      ...rows(40, { speedMps: 15 }),
      ...rows(20, { t0: T0 + 40_000, speedMps: 16.5 }),
      ...rows(3, { t0: T0 + 60_000, speedMps: 15, over: (i) => (i === 0 ? { speed: 13, aLonMin: -0.33 } : {}) }),
      ...rows(30, { t0: T0 + 63_000, speedMps: 25 }),
    ]);

  /** Everything the drive left behind: the rows it took in and stored, its events and trip, the upload, the alerts and the lock screen's states. */
  async function record(h: H, id: string, seen: FeatureRow[], kept: string[]) {
    const events = await createEventsRepo(db).listByTrip(id);
    return {
      rows: seen.map((r) => JSON.stringify(r)),
      kept,
      events,
      trip: await createTripsRepo(db).get(id),
      upload: (await createQueueRepo(db).byKey(`trip:${id}`))?.payload_json ?? null,
      alerts: h.player.delivered.map((d) => JSON.parse(JSON.stringify(d)) as unknown),
      display: h.display.states,
    };
  }

  test('golden: on a dry road in clear air the rows, events, alerts, lock screen and upload are exactly those of a drive with no road state', async () => {
    const clear: WeatherReading = {
      samples: [{ time: 0, code: 3, tempC: 8, rainMmH: 0, precipMmH: 0, snowCmH: 0, windMph: 5, gustMph: 9, visibilityM: 16000, isDay: true }],
      recentRainMm: 0,
      recentSnowCm: 0,
    };
    async function run(over: Over) {
      await freshDb();
      const { dashcam, seen } = rowsSeen();
      const h = build({ dashcam, ...over });
      await h.host.boot();
      await drive(h, judged());
      await settle(h);
      const id = h.host.snapshot().clientTripId!;
      const kept = (await createSamplesRepo(db).range(id, 0, Number.MAX_SAFE_INTEGER)).map((s) => s.row_json);
      clock = T0 + 94_000;
      await h.host.end();
      await settle(h);
      const out = await record(h, id, seen, kept);
      await h.host.stop({ endOpenTrip: false });
      return out;
    }
    // Today's path: a reading with no series (no road state at all).
    const plain = await run({ weatherReading: async () => clear });
    const dry = seriesFetch();
    const series = await run({ weather: undefined, weatherFetch: dry.fetch });
    expect(dry.asked).toHaveLength(1);
    expect(series).toEqual(plain);
    expect(series.rows).toHaveLength(93);
    expect(series.kept).toHaveLength(90);
    expect([...series.rows, ...series.kept].some((r) => r.includes('"road"'))).toBe(false);
    // The drive did judge things: the 56 mph stretch is speeding, the alerts played, the drive uploaded.
    expect(series.events.map((e) => e.type)).toEqual(['speeding']);
    expect(series.alerts.length).toBeGreaterThan(0);
    expect(JSON.parse(series.upload!)).toMatchObject({ weather: 'clear' });
    expect(series.upload).not.toMatch(/lineG|lineMph/);
  });

  test('on a wet road the rows are stamped from the answer on; the events, trip and upload are exactly those of the same drive on a dry road, and the 37 mph stretch and the 0.33 g brake only warn, marked wet', async () => {
    async function run(stepAt: () => StepValues) {
      await freshDb();
      const { dashcam, seen } = rowsSeen();
      const h = buildRoad(seriesFetch(stepAt).fetch, { dashcam, voiceEnabled: () => true });
      // Every alert the driving screen was handed, as it was handed.
      const shown: unknown[] = [];
      const off = h.host.subscribe((st) => {
        if (st.lastAlert !== null && shown.at(-1) !== st.lastAlert) shown.push(st.lastAlert);
      });
      await h.host.boot();
      await drive(h, judged());
      await settle(h);
      const id = h.host.snapshot().clientTripId!;
      const snap = h.host.snapshot();
      const kept = await stored(id);
      clock = T0 + 94_000;
      await h.host.end();
      await settle(h);
      const out = await record(h, id, seen, kept.map((r) => JSON.stringify(r)));
      off();
      await h.host.stop({ endOpenTrip: false });
      return { ...out, snap, seen, stored: kept, shown: [...new Set(shown)], delivered: h.player.delivered };
    }
    const wet = await run(() => WET);
    const dry = await run(() => ({}));

    // Stored with the state, so a relaunch replays the drive alike. The first row came before any answer: unstamped.
    expect(wet.stored).toHaveLength(90);
    expect(wet.stored.slice(5).every((r) => r.road?.g === 'wet')).toBe(true);
    expect(wet.seen).toHaveLength(93);
    expect(wet.seen[0]!.road).toBeUndefined();
    expect(wet.seen.slice(5).every((r) => r.road?.g === 'wet' && r.road.cap === undefined)).toBe(true);
    expect(dry.seen.some((r) => r.road !== undefined)).toBe(false);
    expect(wet.snap).toMatchObject({ limitMph: 35, judgedLimitMph: 31.5, weatherRoad: { road: { g: 'wet' }, title: 'Wet roads' }, weather: { kind: 'wet_road', text: 'Wet roads' } });
    expect(wet.display.at(-1)).toMatchObject({ weatherKind: 'wet_road', weatherText: 'Wet roads', limit: 35 });

    // The score never reads the road: the same events, trip and upload (the drive's weather tag aside: rain against clear).
    const noTag = <T extends object | null | undefined>(o: T) => {
      const { weather: _w, ...rest } = (o ?? {}) as Record<string, unknown>;
      return rest;
    };
    expect(wet.events).toEqual(dry.events);
    expect(wet.events.map((e) => e.type)).toEqual(['speeding']);
    expect(noTag(wet.trip)).toEqual(noTag(dry.trip));
    expect(noTag(JSON.parse(wet.upload!) as object)).toEqual(noTag(JSON.parse(dry.upload!) as object));
    expect(wet.upload).not.toMatch(/lineG|lineMph|"road"/);

    // The regular alerts are the dry drive's; the weather warnings come on top, each like the regular one of its kind.
    const regular = (list: unknown[]) => list.filter((d) => !String((d as { id: string }).id).startsWith('wx-'));
    expect(regular(wet.alerts)).toEqual(dry.alerts);
    expect(dry.alerts.some((d) => String((d as { id: string }).id).startsWith('wx-'))).toBe(false);
    const wx = wet.delivered.filter((d) => d.id.startsWith('wx-'));
    const brake = wx.find((d) => d.kind === 'hard_brake')!;
    expect(brake).toMatchObject({ level: 2, voice: 'Hard brake', intensity: 2 });
    expect(brake.ts).toBeGreaterThanOrEqual(T0 + 60_000);
    expect(brake.ts).toBeLessThan(T0 + 63_000);
    const slow = wx.find((d) => d.kind === 'speeding' && d.ts === T0 + 40_000)!;
    expect(slow).toMatchObject({ level: 1, intensity: 1, holdSession: true });
    expect(slow.voice).toBeUndefined();
    // The driving screen was handed both, marked wet; the dry drive's screen never saw a road.
    expect(wet.shown).toContainEqual({ id: expect.stringMatching(/^wx-speeding-/), type: 'speeding', tier: 'minor', at: T0 + 40_000, road: 'wet' });
    expect(wet.shown).toContainEqual(expect.objectContaining({ id: brake.id, type: 'hard_brake', tier: 'minor', at: brake.ts, road: 'wet' }));
    expect(dry.shown.some((x) => (x as { road?: string }).road !== undefined)).toBe(false);
  });

  test('the halo and the lock screen tint from the judged limit: 34 mph on a wet 35 is tinted, on a dry one plain', async () => {
    const tintAt = async (stepAt: () => StepValues) => {
      await freshDb();
      const h = buildRoad(seriesFetch(stepAt).fetch);
      await h.host.boot();
      const trip = along(rows(30, { speedMps: 15 }));
      await drive(h, trip.slice(0, 10));
      await settle(h);
      await feed(h, trip.slice(10));
      const s = h.host.snapshot();
      const state = h.display.states.at(-1)!;
      await h.host.stop({ endOpenTrip: true });
      return { s, state };
    };
    const wet = await tintAt(() => WET);
    expect(wet.s).toMatchObject({ limitMph: 35, judgedLimitMph: 31.5 });
    expect(wet.state.speedTint).toBe(speedTintOf(wet.s.speedingRatio, 31.5, false));
    expect(wet.state.speedTint).toMatch(/^#[0-9A-F]{6}$/);
    const dry = await tintAt(() => ({}));
    expect(dry.s).toMatchObject({ limitMph: 35, judgedLimitMph: 35, weatherRoad: null });
    expect(dry.state.speedTint).toBeNull();
  });

  test('the stamp gets stricter at once and eases only after the easier state has been read for 5 minutes of row time', async () => {
    // Fog (100 m: a 45 mph cap) until the step 100 s in, clear after: the reading eases at 100 s.
    const { dashcam, seen } = rowsSeen();
    const h = buildRoad(seriesFetch((t) => (t < STEP_S ? { visibility: 100 } : {})).fetch, { dashcam });
    await h.host.boot();
    await drive(h, rows(420, { speedMps: 15 }));
    await h.host.end();
    const byTs = new Map(seen.map((r) => [r.ts, r.road]));
    expect(byTs.get(T0 + 10_000)).toEqual({ cap: 45 });
    expect(byTs.get(T0 + 100_000)).toEqual({ cap: 45 });
    expect(byTs.get(T0 + 100_000 + ROAD_EASE_MS - 1000)).toEqual({ cap: 45 });
    expect(byTs.get(T0 + 100_000 + ROAD_EASE_MS)).toBeUndefined();
    expect(byTs.get(T0 + 419_000)).toBeUndefined();
    await h.host.stop({ endOpenTrip: false });
  });

  test('a sight cap shows the card only while it is under the limit the sign shows (fog at a 45 cap on a 35 moves no line)', async () => {
    // Fog at 100 m: a 45 mph cap, and the dense-fog alert, which names the card either way.
    const fog = () => seriesFetch(() => ({ visibility: 100 })).fetch;
    const slow = buildRoad(fog());
    await slow.host.boot();
    await drive(slow, along(rows(20, { speedMps: 15 })));
    await settle(slow);
    expect(slow.host.snapshot()).toMatchObject({ limitMph: 35, judgedLimitMph: 35, weatherAlert: { kind: 'dense_fog' }, weatherRoad: null });
    await slow.host.stop({ endOpenTrip: true });

    await freshDb();
    const fast = buildRoad(fog(), { limits: fakeLimits(55 * 0.44704) });
    await fast.host.boot();
    await drive(fast, along(rows(20, { speedMps: 15 })));
    await settle(fast);
    expect(fast.host.snapshot()).toMatchObject({
      limitMph: 55,
      judgedLimitMph: 45,
      weatherRoad: { road: { cap: 45 }, title: 'Low visibility' },
      weatherAlert: { kind: 'dense_fog' },
      weather: { kind: 'dense_fog', text: 'Dense fog' },
    });
    await fast.host.stop({ endOpenTrip: true });
  });

  test('the card shows whenever the warning lines are moved; its ✕ hides it for the drive (the lines stay moved) until the road gets stricter, once', async () => {
    // A wet road now, heavy rain from the step 100 s in: the alert (heavy rain within 2 h) shows from the start.
    const h = buildRoad(seriesFetch((t) => (t < STEP_S ? WET : { rain: 2, weather_code: 65 })).fetch);
    await h.host.boot();
    const trip = along(rows(140, { speedMps: 15 }));
    await drive(h, trip.slice(0, 60));
    await settle(h);
    expect(h.host.snapshot()).toMatchObject({
      weatherAlert: { kind: 'heavy_rain' },
      weatherRoad: { road: { g: 'wet' }, title: 'Wet roads' },
      weather: { kind: 'heavy_rain', text: 'Heavy rain' },
    });
    h.host.dismissWeather();
    expect(h.host.snapshot()).toMatchObject({ weatherAlert: null, weatherRoad: null, weather: null });
    expect(h.display.log.at(-1)).toBe('refresh hint -');
    // Still wet: hidden, and still judged wet.
    await feed(h, trip.slice(60, 100));
    expect(h.host.snapshot()).toMatchObject({ weatherAlert: null, weatherRoad: null, weather: null, judgedLimitMph: 31.5 });
    // Heavy rain arrives: stricter than when hidden, so the card comes back (the alert's kind is still the dismissed one).
    await feed(h, trip.slice(100, 110));
    expect(h.host.snapshot()).toMatchObject({
      weatherAlert: { kind: 'heavy_rain' },
      weatherRoad: { road: { g: 'water' }, title: 'Heavy rain' },
      weather: { kind: 'heavy_rain', text: 'Heavy rain' },
      judgedLimitMph: 29.75,
    });
    expect(h.display.states.at(-1)).toMatchObject({ weatherKind: 'heavy_rain', weatherText: 'Heavy rain' });
    h.host.dismissWeather();
    await feed(h, trip.slice(110, 140));
    expect(h.host.snapshot()).toMatchObject({ weatherAlert: null, weatherRoad: null, weather: null, judgedLimitMph: 29.75 });
    await h.host.end();
    expect(h.host.snapshot()).toMatchObject({ weatherRoad: null, weather: null, judgedLimitMph: null });
    await h.host.stop({ endOpenTrip: false });
  });

  test('a road the ✕ hid stays hidden when a new alert brings the card back: the card names the alert, with its own advice', async () => {
    // A wet road all along; from the step 100 s in, gusts to 60 mph at the car (High winds), none in the hours ahead.
    const fetch: FetchLike = async () =>
      answer(
        seriesBody(
          Math.floor(clock / 1000),
          (t) => (t < STEP_S ? WET : { ...WET, wind_gusts_10m: 60 }),
          () => ({ wind_gusts_10m: 9 })
        )
      );
    const h = buildRoad(fetch);
    await h.host.boot();
    const trip = along(rows(140, { speedMps: 15 }));
    await drive(h, trip.slice(0, 60));
    await settle(h);
    expect(h.host.snapshot()).toMatchObject({ weatherAlert: null, weatherRoad: { road: { g: 'wet' }, title: 'Wet roads' } });
    h.host.dismissWeather();
    expect(h.host.snapshot()).toMatchObject({ weatherAlert: null, weatherRoad: null, weather: null });
    await feed(h, trip.slice(60, 140));
    expect(h.host.snapshot()).toMatchObject({
      weatherAlert: { kind: 'high_wind' },
      weatherRoad: null,
      weather: { kind: 'high_wind', text: 'High winds' },
      judgedLimitMph: 31.5,
    });
    await h.host.stop({ endOpenTrip: true });
  });

  test('the road card keeps its object while unchanged, so the driving screen does not re-render for it', async () => {
    const h = buildRoad(seriesFetch(() => WET).fetch);
    await h.host.boot();
    const trip = along(rows(30, { speedMps: 15 }));
    await drive(h, trip.slice(0, 20));
    await settle(h);
    const first = h.host.snapshot().weatherRoad;
    expect(first).toEqual({ road: { g: 'wet' }, title: 'Wet roads' });
    await feed(h, trip.slice(20));
    expect(h.host.snapshot().weatherRoad).toBe(first);
    await h.host.stop({ endOpenTrip: true });
  });

  test('a wet road at 1 °C or colder reads "Slippery roads"; the newest answer is saved for a relaunch', async () => {
    const h = buildRoad(seriesFetch(() => ({ ...WET, temperature_2m: 1 })).fetch);
    await h.host.boot();
    await drive(h, along(rows(20, { speedMps: 15 })));
    await settle(h);
    expect(h.host.snapshot()).toMatchObject({ weatherRoad: { road: { g: 'wet' }, title: 'Slippery roads' } });
    expect(await createSettingsRepo(db).get(WEATHER_HOLD_KEY)).toMatchObject({ fetchedAtMs: expect.any(Number) });
    await h.host.stop({ endOpenTrip: true });
  });
});
