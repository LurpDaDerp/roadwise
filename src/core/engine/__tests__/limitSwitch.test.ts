// A turn onto a road with another limit, through the engine: the "Slow down" alert follows the
// speeding detector's settling grace, and the halo's tint follows the sign, which drops a held
// limit once a row reads another road's.
import { createDetectors } from '@/core/detectors';
import { limit, mph, seq, T0 } from '@/core/detectors/__fixtures__/rows';
import type { AlertEvent, Engine } from '@/core/engine/engine.types';
import { createEngine } from '@/core/engine/machine';
import type { LimitSample } from '@/core/engine/types';

/** An engine whose lookup answers row by row from `limits` (by row index); its alerts. */
function harness(limits: (i: number) => LimitSample): { engine: Engine; alerts: AlertEvent[] } {
  const alerts: AlertEvent[] = [];
  let n = 0;
  let row = 0;
  const engine = createEngine({
    now: () => T0,
    newId: () => `id${(n += 1)}`,
    limits: { lookup: () => limits(row++), prefetch: () => {} },
    createDetectors: () => createDetectors(() => `e${(n += 1)}`),
    ctx: () => ({ platform: 'ios' }),
    onAlert: (a) => alerts.push(a),
    onCheckpoint: async () => {},
    onFinalize: async () => {},
    onCancel: async () => {},
  });
  return { engine, alerts };
}

/** Rows after the warm-up: row i sits at T0 + 31 s + i, at `speedMph(i)`. */
const rows = (n: number, speedMph: (i: number) => number) => seq([n, (i) => ({ speed: mph(speedMph(i)), ts: T0 + 31_000 + i * 1000 })]);

test('turning from a 35 into a 25 at 45 mph: "Slow down" once the grace is over (6 rows past the severe line), not on the turn', async () => {
  const { engine, alerts } = harness((i) => limit(mph(i < 10 ? 35 : 25)));
  await engine.dispatch({ type: 'start', ts: T0, origin: 'manual', continues: false });
  const speeding = () => alerts.filter((a) => a.type === 'speeding' && a.repeat !== true);
  for (const [i, r] of rows(20, (i) => (i < 10 ? 34 : 45)).entries()) {
    await engine.dispatch({ type: 'row', row: r });
    if (i < 16) expect(speeding()).toEqual([]);
  }
  expect(speeding()).toEqual([expect.objectContaining({ tier: 'severe', at: T0 + 31_000 + 16_000 })]);
});

test("the sign's held limit, and the tint on it, drop when a row reads another road's limit", async () => {
  const parallel = limit(mph(45), 'statutory', { matchConfidence: 0.6, parallelRoads: true });
  const { engine } = harness((i) => (i < 5 ? limit(mph(25)) : parallel));
  await engine.dispatch({ type: 'start', ts: T0, origin: 'manual', continues: false });
  const list = rows(7, (i) => (i < 5 ? 24 : 40));
  for (const r of list.slice(0, 5)) await engine.dispatch({ type: 'row', row: r });
  expect(engine.snapshot()).toMatchObject({ limitMph: 25 });
  // Beside the ramp at 40 mph: the 25 is not held on the sign, so the halo is not red over it.
  await engine.dispatch({ type: 'row', row: list[5]! });
  expect(engine.snapshot()).toMatchObject({ limitMph: null, speedingRatio: null, speedingOver: false });
});

describe('on a wet road, the weather "Slow down" waits out the same grace', () => {
  const wet = { g: 'wet' } as const;
  const wetRows = (n: number, speedMph: (i: number) => number) => rows(n, speedMph).map((r) => ({ ...r, road: wet }));

  test('at 55 mph on a 60, the match naming a 25 street for 2 rows: no alert, no shake, no band', async () => {
    const { engine, alerts } = harness((i) => limit(mph(i === 10 || i === 11 ? 25 : 60)));
    await engine.dispatch({ type: 'start', ts: T0, origin: 'manual', continues: false });
    for (const r of wetRows(20, () => 55)) {
      await engine.dispatch({ type: 'row', row: r });
      expect(engine.snapshot()).toMatchObject({ speedingWeather: null, lastShake: null });
    }
    expect(alerts.filter((a) => a.type === 'speeding')).toEqual([]);
  });

  test('turning from a 35 into a 25 at 45 mph: one "Slow down", the speeding one after the grace', async () => {
    const { engine, alerts } = harness((i) => limit(mph(i < 10 ? 35 : 25)));
    await engine.dispatch({ type: 'start', ts: T0, origin: 'manual', continues: false });
    for (const r of wetRows(20, (i) => (i < 10 ? 34 : 45))) await engine.dispatch({ type: 'row', row: r });
    const first = alerts.filter((a) => a.type === 'speeding' && a.repeat !== true);
    expect(first).toEqual([expect.objectContaining({ tier: 'severe', at: T0 + 31_000 + 16_000 })]);
    expect(first[0]!.road).toBeUndefined();
  });
});
