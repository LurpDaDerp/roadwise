import { limitReadMph, LIMIT_HOLD_MS, nextDisplayLimit, NO_DISPLAY_LIMIT, type DisplayLimit } from '@/core/engine/displayLimit';
import type { FeatureRow, LimitSample } from '@/core/engine/types';
import { mphToMps } from '@/lib/units';

/** One row a second from t = 0: each the row's own limit (null: none); the sign after each. */
function run(limits: (number | null)[]): (number | null)[] {
  let d: DisplayLimit = NO_DISPLAY_LIMIT;
  return limits.map((mph, i) => {
    d = nextDisplayLimit(d, i * 1000, mph);
    return d.mph;
  });
}

test('a limit shows at once; a new one replaces it at once', () => {
  expect(LIMIT_HOLD_MS).toBe(10_000);
  expect(run([35, 35, 45, 25])).toEqual([35, 35, 45, 25]);
});

test('a row without one keeps the last limit up for 10 s, then "-"', () => {
  const out = run([35, ...Array<null>(11).fill(null)]);
  expect(out.slice(0, 11)).toEqual(Array<number>(11).fill(35));
  expect(out[11]).toBeNull();
});

test('a new limit during the hold shows at once and starts the hold again', () => {
  const out = run([35, null, null, 45, ...Array<null>(10).fill(null), null]);
  expect(out[3]).toBe(45);
  expect(out[13]).toBe(45);
  expect(out[14]).toBeNull();
});

test('nothing before the first limit; an unchanged value is the same object', () => {
  expect(run([null, null])).toEqual([null, null]);
  const a = nextDisplayLimit(NO_DISPLAY_LIMIT, 0, null);
  expect(a).toBe(NO_DISPLAY_LIMIT);
});

describe('a row that read a road the sign cannot show', () => {
  /** One row a second: [shown limit, read limit, speed mph]; the sign after each. */
  function runRead(rows: [number | null, number | null, number | null][]): (number | null)[] {
    let d: DisplayLimit = NO_DISPLAY_LIMIT;
    return rows.map(([mph, readMph, speedMph], i) => {
      d = nextDisplayLimit(d, i * 1000, mph, { readMph, speedMph });
      return d.mph;
    });
  }

  test('naming another number: "-" at once, and a later dropout does not bring the old limit back', () => {
    // 25 shown, then a parallel stretch whose nearest road is a 45 ramp, then two rows with nothing read.
    expect(runRead([[25, 25, 24], [null, 45, 30], [null, null, 32], [null, null, 34]])).toEqual([25, null, null, null]);
  });

  test('naming the same number: held, until the speed is past that limit’s speeding line (28.2 on a 25)', () => {
    expect(runRead([[25, 25, 24], [null, 25, 26], [null, 25, 28], [null, 25, 29], [null, null, 30]])).toEqual([25, 25, 25, null, null]);
  });

  test('a dropout (no lookup, no road, a poor fix) holds as before, whatever the speed', () => {
    expect(runRead([[25, 25, 24], [null, null, 45], [null, null, 50]])).toEqual([25, 25, 25]);
  });

  test('limitReadMph: the matched limit, shown or not, on a fix the sign may use; null for none', () => {
    const row = { gnssValid: true, hAcc: 10 } as FeatureRow;
    const parallel: LimitSample = { limitMps: mphToMps(45), source: 'statutory', matchConfidence: 0.6, parallelRoads: true };
    expect(limitReadMph(row, parallel)).toBe(45);
    expect(limitReadMph({ ...row, hAcc: 31 }, parallel)).toBeNull();
    expect(limitReadMph({ ...row, gnssValid: false }, parallel)).toBeNull();
    expect(limitReadMph(row, { limitMps: null, source: 'unknown', matchConfidence: 0, parallelRoads: true })).toBeNull();
  });
});
