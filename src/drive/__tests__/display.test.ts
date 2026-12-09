import { speedTolerance } from '@scoring';

import {
  createDriveDisplay,
  DISPLAY_KEEPALIVE_MS,
  LIVE_BURST,
  LIVE_CONFIRM_MS,
  LIVE_MIN_INTERVAL_MS,
  LIVE_REFILL_MS,
  toLive,
  type DriveDisplayState,
} from '@/drive/display';
import { setDisplayLook, type DisplayLook } from '@/drive/displayLook';
import { createLimitLevelTracker, LIMIT_LEVEL_DROP_MS, LIMIT_LEVEL_FROM, LIMIT_LEVEL_MARGIN, rawLimitLevel } from '@/drive/limitLevel';
import { HALO_TINT_FULL_D, speedingExcess, speedingTint } from '@/ui/drive/halo';

const START = 1_700_000_000_000;

// The host always sends the hint and the weather (values or null), as native's contract asks.
const state = (over: Partial<DriveDisplayState> = {}): DriveDisplayState => ({
  speed: 30,
  limit: 35,
  unit: 'mph',
  points: null,
  pointsDelta: null,
  stopped: false,
  speedTint: '#FFCC00',
  speeding: false,
  notDrivingAvailable: false,
  weatherKind: null,
  weatherText: null,
  startedAt: START,
  ...over,
});

function sinks() {
  const set = jest.fn(async (_s: DriveDisplayState) => {});
  const live = { start: jest.fn(async () => true), end: jest.fn(async () => {}) };
  return { set, live };
}

/** A manual clock and timer queue for iOS's held change. */
function clock() {
  let now = 0;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  return {
    now: () => now,
    later: (fn: () => void, ms: number) => {
      const t = { at: now + ms, fn, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
    /** Moves the clock to `to`, running due timers in order. */
    to(to: number) {
      for (;;) {
        const next = timers.filter((t) => t.live && t.at <= to).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = Math.max(now, next.at);
        next.live = false;
        next.fn();
      }
      now = to;
    },
    pending: () => timers.filter((t) => t.live).length,
  };
}

const last = (set: jest.Mock): DriveDisplayState => set.mock.calls.at(-1)![0] as DriveDisplayState;

afterEach(() => setDisplayLook(null));

describe('the limit colour steps (limitLevel.ts)', () => {
  test('the steps start at 0.4 of a tolerance, the speeding line and where the halo is full red', () => {
    expect(LIMIT_LEVEL_FROM).toEqual([0.4, 1, HALO_TINT_FULL_D]);
    expect(rawLimitLevel(null)).toBe(0);
    expect(rawLimitLevel(-0.5)).toBe(0);
    expect(rawLimitLevel(0.39)).toBe(0);
    expect(rawLimitLevel(0.4)).toBe(1);
    expect(rawLimitLevel(0.99)).toBe(1);
    expect(rawLimitLevel(1)).toBe(2);
    expect(rawLimitLevel(HALO_TINT_FULL_D)).toBe(3);
    expect(rawLimitLevel(Number.NaN)).toBe(0);
    // In mph on a 35: amber from about 37, orange from 39.8 (the speeding line), red from about 42.
    const at = (mph: number) => rawLimitLevel(speedingExcess(mph / 35, 35));
    expect([36, 37, 39, 40, 41, 42.1].map(at)).toEqual([0, 1, 1, 2, 2, 3]);
    // The steps sit on the halo's own tint: orange where it is half way (the line), red where it is full.
    expect(speedingTint(1 + speedTolerance(35) / 35, 35)).toBeCloseTo(0.5, 6);
    expect(speedingTint(1 + (HALO_TINT_FULL_D * speedTolerance(35)) / 35, 35)).toBeCloseTo(1, 6);
  });

  test('a step up shows at once; a step down waits for the margin and then the dwell', () => {
    const t = createLimitLevelTracker();
    expect(t.next(0.2, 35, 0)).toBe(0);
    expect(t.next(1.5, 35, 1000)).toBe(3);
    // Inside the margin under red's start: red holds, however long.
    expect(t.next(HALO_TINT_FULL_D - LIMIT_LEVEL_MARGIN + 0.01, 35, 2000)).toBe(3);
    expect(t.next(HALO_TINT_FULL_D - LIMIT_LEVEL_MARGIN + 0.01, 35, 60_000)).toBe(3);
    // Past the margin: still red until it has stayed past it for the dwell.
    expect(t.next(1.2, 35, 61_000)).toBe(3);
    expect(t.next(1.2, 35, 61_000 + LIMIT_LEVEL_DROP_MS - 1)).toBe(3);
    expect(t.next(1.2, 35, 61_000 + LIMIT_LEVEL_DROP_MS)).toBe(2);
    // A dip that comes back inside the margin restarts the dwell.
    expect(t.next(0.5, 35, 70_000)).toBe(2);
    expect(t.next(0.9, 35, 71_000)).toBe(2);
    expect(t.next(0.5, 35, 72_000)).toBe(2);
    expect(t.next(0.5, 35, 72_000 + LIMIT_LEVEL_DROP_MS - 1)).toBe(2);
    expect(t.next(0.5, 35, 72_000 + LIMIT_LEVEL_DROP_MS)).toBe(1);
    // Straight to the step the speed is in (here none).
    expect(t.next(-1, 35, 80_000)).toBe(1);
    expect(t.next(-1, 35, 80_000 + LIMIT_LEVEL_DROP_MS)).toBe(0);
  });

  test('a new limit (or none) takes its step at once', () => {
    const t = createLimitLevelTracker();
    expect(t.next(1.2, 35, 0)).toBe(2);
    expect(t.next(-0.8, 55, 1000)).toBe(0);
    expect(t.next(1.2, 55, 2000)).toBe(2);
    expect(t.next(null, null, 3000)).toBe(0);
    t.reset();
    expect(t.level).toBe(0);
  });
});

describe('the background display', () => {
  test('iOS: the drive start starts the Live Activity with the step and the drive start, never the speed; the end ends it once', () => {
    const c = clock();
    const { set, live } = sinks();
    const d = createDriveDisplay({ setDriveDisplay: set, liveDrive: live }, { now: c.now, platform: 'ios', later: c.later });
    d.start(state(), 1.2);
    expect(live.start).toHaveBeenCalledTimes(1);
    expect(live.start.mock.calls[0]).toEqual([expect.objectContaining({ limit: 35, limitLevel: 2, startedAt: START, speed: null, speedTint: null, speeding: true })]);
    expect(last(set)).toMatchObject({ limit: 35, limitLevel: 2, startedAt: START, speed: null, speedTint: null, speeding: true });
    d.end();
    expect(live.end).toHaveBeenCalledTimes(1);
    // No `ended` display call on iOS: that would end the activity a second time through the bridge.
    expect(set).toHaveBeenCalledTimes(1);
  });

  test('Android: no Live Activity; the end goes through the display call with `ended`, in the start call’s unit', () => {
    const { set, live } = sinks();
    const d = createDriveDisplay({ setDriveDisplay: set, liveDrive: live }, { now: () => 0, platform: 'android' });
    d.start(state({ limit: null, unit: 'km/h', stopped: true }));
    d.end();
    expect(live.start).not.toHaveBeenCalled();
    expect(live.end).not.toHaveBeenCalled();
    expect(last(set)).toMatchObject({ unit: 'km/h', ended: true });
  });

  test.each(['ios', 'android'])('%s: a moving speed sends nothing; only a new step or a new limit does', (platform) => {
    const c = clock();
    const { set } = sinks();
    const d = createDriveDisplay({ setDriveDisplay: set }, { now: c.now, platform, later: c.later });
    d.start(state(), -0.5);
    expect(set).toHaveBeenCalledTimes(1);
    // 30 s of speeds wandering under the limit, a row a second.
    for (let i = 1; i <= 30; i += 1) {
      c.to(i * 1000);
      d.update(state({ speed: 25 + (i % 7), speedTint: i % 2 ? '#FFEEAA' : null }), -0.5 + (i % 3) * 0.1);
    }
    // iOS re-sends its first state once (the confirm); Android never does inside the minute.
    expect(set).toHaveBeenCalledTimes(platform === 'ios' ? 2 : 1);
    const before = set.mock.calls.length;
    c.to(31_000);
    d.update(state({ speed: 37 }), 0.5);
    expect(set).toHaveBeenCalledTimes(before + 1);
    expect(last(set)).toMatchObject({ limitLevel: 1, speeding: true, speed: null });
    c.to(32_000);
    d.update(state({ limit: 45, speed: 37 }), -1);
    expect(set).toHaveBeenCalledTimes(before + 2);
    expect(last(set)).toMatchObject({ limit: 45, limitLevel: 0, speeding: false });
  });

  test('iOS: three changes go out at once, the rest wait for the allowance (one every 10 s), the newest then', () => {
    const c = clock();
    const { set } = sinks();
    const d = createDriveDisplay({ setDriveDisplay: set }, { now: c.now, platform: 'ios', later: c.later });
    expect(LIVE_BURST).toBe(3);
    expect(LIVE_REFILL_MS).toBe(10_000);
    expect(LIVE_MIN_INTERVAL_MS).toBe(1000);
    c.to(0);
    d.start(state(), 0);
    // The start spent one; it grows back while the car drives under the limit.
    c.to(20_000);
    d.update(state(), 0.5);
    c.to(21_000);
    d.update(state(), 1.1);
    c.to(22_000);
    d.update(state(), 1.6);
    expect(set.mock.calls.map((x) => x[0].limitLevel)).toEqual([0, 1, 2, 3]);
    // A fourth change a second later waits: the allowance is spent.
    c.to(23_000);
    d.update(state({ limit: 40 }), 1.2);
    expect(set).toHaveBeenCalledTimes(4);
    expect(c.pending()).toBe(1);
    c.to(24_000);
    d.update(state({ limit: 40 }), 0.2);
    // Held until the allowance has room, then the newest state goes.
    c.to(29_999);
    expect(set).toHaveBeenCalledTimes(4);
    c.to(30_000);
    expect(set).toHaveBeenCalledTimes(5);
    expect(last(set)).toMatchObject({ limit: 40, limitLevel: 0 });
  });

  test('two changes never go out within a second of each other', () => {
    const c = clock();
    const { set } = sinks();
    const d = createDriveDisplay({ setDriveDisplay: set }, { now: c.now, platform: 'ios', later: c.later });
    d.start(state(), 0);
    c.to(30_000);
    d.update(state({ limit: 40 }), 0);
    c.to(30_400);
    d.update(state({ limit: 45 }), 0);
    expect(set).toHaveBeenCalledTimes(2);
    c.to(31_000);
    expect(set).toHaveBeenCalledTimes(3);
    expect(last(set).limit).toBe(45);
  });

  test('Android: a held change goes out with the first update past its time (no timers)', () => {
    let now = 0;
    const { set } = sinks();
    const later = jest.fn(() => () => {});
    const d = createDriveDisplay({ setDriveDisplay: set }, { now: () => now, platform: 'android', later });
    d.start(state(), 0);
    now = 30_000;
    d.update(state({ limit: 40 }), 0);
    now = 30_500;
    d.update(state({ limit: 45 }), 0);
    expect(set).toHaveBeenCalledTimes(2);
    now = 31_000;
    d.update(state({ limit: 45 }), 0);
    expect(set).toHaveBeenCalledTimes(3);
    expect(later).not.toHaveBeenCalled();
  });

  test('the first known limit goes out at once, whatever the allowance', () => {
    const c = clock();
    const { set } = sinks();
    const d = createDriveDisplay({ setDriveDisplay: set }, { now: c.now, platform: 'ios', later: c.later });
    d.start(state({ limit: null }), null);
    c.to(100);
    d.update(state({ limit: 35 }), 0);
    expect(set).toHaveBeenCalledTimes(2);
    expect(last(set).limit).toBe(35);
  });

  test('iOS: a change is sent once more 10 s later if nothing changed; then every 60 s', () => {
    const c = clock();
    const at: number[] = [];
    const d = createDriveDisplay({ setDriveDisplay: () => void at.push(c.now()) }, { now: c.now, platform: 'ios', later: c.later });
    expect(LIVE_CONFIRM_MS).toBe(10_000);
    expect(DISPLAY_KEEPALIVE_MS).toBe(60_000);
    d.start(state(), 0);
    for (let t = 1000; t <= 130_000; t += 1000) {
      c.to(t);
      d.update(state(), 0);
    }
    // the start, its confirm 10 s later, then the keepalive every 60 s after that
    expect(at).toEqual([0, 10_000, 70_000, 130_000]);
  });

  test('Android: an unchanged state goes out again every 60 s only', () => {
    let now = 0;
    const { set } = sinks();
    const d = createDriveDisplay({ setDriveDisplay: set }, { now: () => now, platform: 'android' });
    d.start(state(), 0);
    for (now = 1000; now <= 125_000; now += 1000) d.update(state(), 0);
    expect(set).toHaveBeenCalledTimes(3);
  });

  test('iOS in front: only the keepalive; going behind sends the newest state at once; Android ignores it', () => {
    const c = clock();
    const { set } = sinks();
    const d = createDriveDisplay({ setDriveDisplay: set }, { now: c.now, platform: 'ios', later: c.later });
    d.start(state(), 0);
    d.setFront!(true);
    c.to(5000);
    d.update(state({ limit: 40 }), 1.2);
    c.to(30_000);
    d.update(state({ limit: 45 }), 1.2);
    expect(set).toHaveBeenCalledTimes(1);
    c.to(60_000);
    d.update(state({ limit: 45 }), 1.2);
    expect(set).toHaveBeenCalledTimes(2);
    c.to(61_000);
    d.update(state({ limit: 50 }), -1);
    expect(set).toHaveBeenCalledTimes(2);
    d.setFront!(false);
    expect(set).toHaveBeenCalledTimes(3);
    expect(last(set)).toMatchObject({ limit: 50, limitLevel: 0 });

    let now = 0;
    const a = sinks();
    const android = createDriveDisplay({ setDriveDisplay: a.set }, { now: () => now, platform: 'android' });
    android.start(state(), 0);
    android.setFront!(true);
    now = 5000;
    android.update(state({ limit: 40 }), 0);
    expect(a.set).toHaveBeenCalledTimes(2);
  });

  test('refresh sends at once, outside the allowance, unless nothing shown changed', () => {
    const c = clock();
    const { set } = sinks();
    const d = createDriveDisplay({ setDriveDisplay: set }, { now: c.now, platform: 'ios', later: c.later });
    d.start(state({ notDrivingAvailable: true }), 0);
    c.to(100);
    d.refresh!(state({ notDrivingAvailable: false }));
    expect(set).toHaveBeenCalledTimes(2);
    expect(last(set).notDrivingAvailable).toBe(false);
    c.to(200);
    d.refresh!(state({ notDrivingAvailable: false }));
    expect(set).toHaveBeenCalledTimes(2);
    // without an excess it keeps the last one
    c.to(300);
    d.refresh!(state({ weatherKind: 'heavy_rain', weatherText: 'Heavy rain' }));
    expect(last(set)).toMatchObject({ weatherKind: 'heavy_rain', limitLevel: 0 });
  });

  test('every state wears the app’s sky; a new sky is a change', () => {
    const look: DisplayLook = { skyTop: '#111111', skyMid: '#222222', skyLow: '#333333', accent: '#444444', night: false };
    setDisplayLook(look);
    let now = 0;
    const { set } = sinks();
    const d = createDriveDisplay({ setDriveDisplay: set }, { now: () => now, platform: 'android' });
    d.start(state(), 0);
    expect(last(set)).toMatchObject({ skyTop: '#111111', skyMid: '#222222', skyLow: '#333333', accent: '#444444' });
    setDisplayLook({ ...look, skyMid: '#555555' });
    now = 30_000;
    d.update(state(), 0);
    expect(last(set).skyMid).toBe('#555555');
  });

  test('toLive carries the step and the drive start; a missing sink or a throwing one never breaks a drive', () => {
    expect(toLive({ ...state(), limitLevel: 3 })).toEqual({
      speed: 30,
      limit: 35,
      unit: 'mph',
      speedTint: '#FFCC00',
      speeding: false,
      notDrivingAvailable: false,
      weatherKind: null,
      weatherText: null,
      skyTop: null,
      skyMid: null,
      skyLow: null,
      accent: null,
      limitLevel: 3,
      startedAt: START,
    });
    const onError = jest.fn();
    const d = createDriveDisplay(
      {
        setDriveDisplay: () => {
          throw new Error('boom');
        },
        liveDrive: { start: async () => Promise.reject(new Error('no')), end: async () => {} },
      },
      { now: () => 0, platform: 'ios', onError, later: () => () => {} }
    );
    expect(() => d.start(state(), 0)).not.toThrow();
    expect(() => d.update(state({ limit: 40 }), 0)).not.toThrow();
    expect(onError).toHaveBeenCalled();
    const none = createDriveDisplay({}, { now: () => 0, platform: 'ios' });
    expect(() => {
      none.start(state(), 0);
      none.update(state(), 0);
      none.end();
    }).not.toThrow();
  });

  test.each(['ios', 'android'])('%s: an hour of city driving round the limit stays well inside the allowance', (platform) => {
    // A row a second for an hour: the speed swings round a 35 limit (stops, sprints, cruising a
    // little over), the limit changing every 90 s. No window may carry more than the allowance (3 at once,
    // one more each 10 s), and the limit and every step that lasts must reach the surface.
    const c = clock();
    const sent: { at: number; s: DriveDisplayState }[] = [];
    const d = createDriveDisplay({ setDriveDisplay: (s) => void sent.push({ at: c.now(), s }) }, { now: c.now, platform, later: c.later });
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const limits = [25, 35, 45, 35];
    d.start(state(), 0);
    let mph = 30;
    /** Each second's raw step and limit, to check the surface follows. */
    const truth: { at: number; step: number; limit: number }[] = [];
    for (let t = 1; t <= 3600; t += 1) {
      c.to(t * 1000);
      const limit = limits[Math.floor(t / 90) % limits.length]!;
      mph = Math.max(0, Math.min(limit + 12, mph + (rnd() - 0.5) * 6 + (limit + 2 - mph) * 0.05));
      const excess = speedingExcess(mph / limit, limit);
      truth.push({ at: t * 1000, step: rawLimitLevel(excess), limit });
      d.update(state({ limit, speed: Math.round(mph) }), excess);
    }
    // Never more than the allowance (3 at once, one more each 10 s) in any window, never two within a second.
    for (let i = 0; i < sent.length; i += 1) {
      expect(sent.filter((x) => x.at >= sent[i]!.at && x.at < sent[i]!.at + 60_000).length).toBeLessThanOrEqual(LIVE_BURST + 6);
      expect(sent.filter((x) => x.at >= sent[i]!.at && x.at < sent[i]!.at + 600_000).length).toBeLessThanOrEqual(LIVE_BURST + 60);
      if (i > 0) expect(sent[i]!.at - sent[i - 1]!.at).toBeGreaterThanOrEqual(LIVE_MIN_INTERVAL_MS);
    }
    // Far fewer than one a second, and the limit shown is never more than 20 s behind the road's.
    expect(sent.length).toBeLessThan(3600 / 8);
    let changedAt = truth[0]!.at;
    truth.forEach((row, i) => {
      if (i > 0 && row.limit !== truth[i - 1]!.limit) changedAt = row.at;
      const shown = [...sent].reverse().find((x) => x.at <= row.at)!;
      if (shown.s.limit !== row.limit) expect(row.at - changedAt).toBeLessThanOrEqual(20_000);
    });
    // (for the record: how many updates the hour took)
    expect({ platform, updates: sent.length }).toEqual({ platform, updates: expect.any(Number) });
    // Every step the speed held for 30 s or more reached the surface.
    let runStart = 0;
    for (let i = 1; i <= truth.length; i += 1) {
      if (i === truth.length || truth[i]!.step !== truth[runStart]!.step || truth[i]!.limit !== truth[runStart]!.limit) {
        const run = truth.slice(runStart, i);
        if (run.length >= 30) {
          const end = run.at(-1)!.at;
          const shown = [...sent].reverse().find((x) => x.at <= end)!;
          expect({ at: end, step: shown.s.limitLevel }).toEqual({ at: end, step: run[0]!.step });
        }
        runStart = i;
      }
    }
  });
});
