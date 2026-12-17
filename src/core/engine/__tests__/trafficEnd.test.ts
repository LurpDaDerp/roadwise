// Heavy traffic (product spec "How a drive ends"): a car that creeps the whole time is never ended
// by the parking-spot end, the 5-min still end or a misread walk, and a car that has really parked
// still ends exactly as soon as before. Through the real engine; every time is on the row clock.
import type { MotionActivity } from '@drive-sense';

import { createDetectors } from '@/core/detectors';
import { limit, mph, row } from '@/core/detectors/__fixtures__/rows';
import type { EngineDeps, TripSession } from '@/core/engine/engine.types';
import { createEngine } from '@/core/engine/machine';
import type { FeatureRow } from '@/core/engine/types';

const T0 = 1_700_000_000_000;
const LAT = 47.6062;
const LNG = -122.3321;
const M_PER_DEG_LNG = ((6371008.8 * Math.PI) / 180) * Math.cos((LAT * Math.PI) / 180);

interface Seg {
  n: number;
  mps: number;
  over?: (i: number) => Partial<FeatureRow>;
}

/** Rows at 1 Hz from `t0`, `x0` metres east, the position integrated east at each row's speed. */
function path(t0: number, x0: number, ...segs: Seg[]): FeatureRow[] {
  const out: FeatureRow[] = [];
  let ts = t0;
  let x = x0;
  for (const seg of segs) {
    for (let i = 0; i < seg.n; i += 1) {
      out.push(row({ ts, lat: LAT, lng: LNG + x / M_PER_DEG_LNG, speed: seg.mps, ...(seg.over?.(i) ?? {}) }));
      x += seg.mps;
      ts += 1000;
    }
  }
  return out;
}

async function started(over: Partial<EngineDeps> = {}) {
  const finalized: Readonly<TripSession>[] = [];
  let n = 0;
  const engine = createEngine({
    now: () => T0,
    newId: () => `id${(n += 1)}`,
    limits: { lookup: () => limit(mph(35)), prefetch: () => {} },
    createDetectors: () => createDetectors(() => `e${(n += 1)}`),
    ctx: () => ({ platform: 'ios' }),
    onAlert: () => {},
    onCheckpoint: async () => {},
    onFinalize: async (s) => {
      finalized.push(s);
    },
    onCancel: async () => {},
    ...over,
  });
  await engine.dispatch({ type: 'start', ts: T0, origin: 'auto', continues: false });
  const feed = async (rows: FeatureRow[]): Promise<void> => {
    for (const r of rows) await engine.dispatch({ type: 'row', row: r });
  };
  const report = (type: MotionActivity['type'], ts: number) =>
    engine.dispatch({ type: 'motion', activity: { type, confidence: 'high', ts }, ts });
  return { finalized, feed, report, status: () => engine.snapshot().status };
}

/** 60 s at 30 mph from T0; the car then is `STOP_X` metres east. */
const DRIVE: Seg = { n: 60, mps: mph(30) };
const DRIVE_END = T0 + 60_000;
const STOP_X = 60 * mph(30);
const spotAt = (m: number) => ({ lat: LAT, lng: LNG + m / M_PER_DEG_LNG });
const inHand = { handlingScore: 0.9, gravityStability: 0.5, orientationDelta: 0.2 };

describe('a jam beside a known parking spot', () => {
  /** 6 s standing, 6 s at 2.5 mph: 6.7 m a cycle, never over 3 mph. */
  const creep = (cycles: number, over?: Seg['over']): Seg[] =>
    Array.from({ length: cycles }, () => [{ n: 6, mps: 0, over }, { n: 6, mps: mph(2.5), over }] as Seg[]).flat();

  test('creeping at 3 mph or less with a still report does not end the drive', async () => {
    const h = await started({ parkingSpots: () => [spotAt(STOP_X + 30)] });
    const rows = path(T0, 0, DRIVE, ...creep(12));
    await h.feed(rows.slice(0, 70));
    await h.report('stationary', T0 + 69_000);
    await h.feed(rows.slice(70));
    expect(h.status()).toBe('recording');
  });

  test('once the creep ends and the car parks there, it ends a minute after', async () => {
    const h = await started({ parkingSpots: () => [spotAt(STOP_X + 60)] });
    const rows = path(T0, 0, DRIVE, ...creep(8), { n: 75, mps: 0 });
    await h.feed(rows.slice(0, 70));
    await h.report('stationary', T0 + 69_000);
    await h.feed(rows.slice(70));
    expect(h.finalized[0]).toMatchObject({ endCause: 'stopped' });
  });

  test('a parked car whose GPS drifts 40 m ends a minute after the stop, as a still one does', async () => {
    const h = await started({ parkingSpots: () => [spotAt(STOP_X)] });
    const parked = path(T0 + 60_000, STOP_X, { n: 60, mps: 0 }).map((r, i) => ({ ...r, lng: LNG + (STOP_X + (i * 40) / 60) / M_PER_DEG_LNG }));
    await h.feed(path(T0, 0, DRIVE));
    await h.feed(parked.slice(0, 5));
    await h.report('stationary', T0 + 64_000);
    await h.feed(parked.slice(5, 59));
    expect(h.status()).toBe('recording');
    await h.feed(parked.slice(59));
    expect(h.finalized[0]).toMatchObject({ endCause: 'stopped', endedAt: DRIVE_END });
  });

  test.each([
    ['counted by the pedometer', (i: number) => ({ steps: Math.floor(i / 2) })],
    ['with the phone carried and no pedometer', () => inHand],
  ])('a driver strolling off (%s) is no creep: it ends a minute after the stop', async (_name, over) => {
    const h = await started({ parkingSpots: () => [spotAt(STOP_X)] });
    const rows = path(T0, 0, DRIVE, { n: 60, mps: mph(2), over });
    await h.feed(rows.slice(0, 65));
    await h.report('stationary', T0 + 64_000);
    await h.feed(rows.slice(65));
    expect(h.finalized[0]).toMatchObject({ endCause: 'stopped', endedAt: DRIVE_END });
  });
});

describe('a queue at walking pace with the phone in hand or in a pocket', () => {
  /** 7 s stopped, 5 s at 3.5 mph: about 100 m every 2.6 min. */
  const jam = (minutes: number, over: Seg['over']): Seg[] =>
    Array.from({ length: minutes * 5 }, () => [{ n: 7, mps: 0, over }, { n: 5, mps: mph(3.5), over }] as Seg[]).flat();

  test('a step counter that counts no steps shows it is the car: the drive stays open', async () => {
    const h = await started();
    await h.feed(path(T0, 0, { ...DRIVE, over: () => ({ steps: 12 }) }, ...jam(25, () => ({ ...inHand, steps: 12 }))));
    expect(h.status()).toBe('recording');
  });

  test('with steps counted, or no step counter, the 5-min end stands', async () => {
    let steps = 0;
    // 16 steps a 12 s cycle at most: under the step end's pace, well over a car's none.
    for (const over of [() => ({ ...inHand, steps: Math.floor((steps += 0.7)) }), () => inHand]) {
      const h = await started();
      await h.feed(path(T0, 0, { ...DRIVE, over: () => ({ steps: 0 }) }, ...jam(12, over)));
      expect(h.finalized[0]).toMatchObject({ endCause: 'stopped', endedAt: DRIVE_END });
    }
  });
});

describe('a walk misread in stop and go', () => {
  const creepThenStop = (over?: Seg['over']): FeatureRow[] =>
    path(T0, 0, { ...DRIVE, over }, { n: 10, mps: mph(4), over }, { n: 20, mps: mph(8), over }, { n: 60, mps: 0, over });

  test('50 m on with no steps counted it was the car: the next stop ends nothing', async () => {
    const h = await started();
    const rows = creepThenStop(() => ({ steps: 12 }));
    await h.feed(rows.slice(0, 65));
    await h.report('walking', T0 + 64_000);
    await h.feed(rows.slice(65));
    expect(h.status()).toBe('recording');
  });

  test('with no step counter nothing disproves it: it ends as any walk does', async () => {
    const h = await started();
    const rows = creepThenStop();
    await h.feed(rows.slice(0, 65));
    await h.report('walking', T0 + 64_000);
    await h.feed(rows.slice(65));
    expect(h.finalized[0]).toMatchObject({ endCause: 'walking' });
  });

  test('a real walk after parking ends it 10 s after it began, also when the step count comes late', async () => {
    const h = await started();
    const rows = path(T0, 0, { ...DRIVE, over: () => ({ steps: 12 }) }, { n: 10, mps: 0, over: () => ({ steps: 12 }) }, { n: 60, mps: mph(3), over: () => ({ ...inHand, steps: 12 }) });
    await h.feed(rows.slice(0, 73));
    await h.report('walking', T0 + 70_000);
    await h.feed(rows.slice(73, 79));
    expect(h.status()).toBe('recording');
    await h.feed(rows.slice(79, 80));
    expect(h.finalized[0]).toMatchObject({ endCause: 'walking', endedAt: DRIVE_END });
  });
});
