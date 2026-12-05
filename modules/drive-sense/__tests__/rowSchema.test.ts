/** @jest-environment node */
// `parseRow` is the only gate between what native emits and M1's engine (R2's row contract).
import { parseActivity, parseRow, parseSpeed, resetUnknownRowKeys, ROW_DECIMALS, roundTo, unknownRowKeys } from '../src/rowSchema';
import type { FeatureRow } from '../src/types';
import { sampleRows } from '../scripts/sampleRows';

/** A trace row as the fixtures hold it, rounded the way `parseRow` rounds. */
const rounded = (row: FeatureRow): FeatureRow => {
  const out = { ...row };
  for (const key of Object.keys(ROW_DECIMALS) as (keyof typeof ROW_DECIMALS)[]) {
    const v = out[key];
    if (v !== undefined) out[key] = roundTo(v, ROW_DECIMALS[key]);
  }
  return out;
};

const good = rounded(sampleRows(12)[10]!);
/** The seven lift keys of a lift second, at the kept precision (2 decimals). */
const LIFT = { lx: -0.01, ly: 0.19, lz: 0.05, lu: 0.17, ld: 0.84, lv: 0.47, lq: 0.99 } as const;

test('a row already at the kept precision passes unchanged', () => {
  expect(parseRow(good)).toEqual(good);
  expect(parseRow(JSON.parse(JSON.stringify(good)))).toEqual(good);
});

describe('rounding (ruling D2 concern 1)', () => {
  test('the table names every numeric field but ts, with the ruled precisions', () => {
    const lifted: FeatureRow = { ...good, ...LIFT };
    const numeric = Object.keys(lifted)
      .filter((k) => typeof lifted[k as keyof FeatureRow] === 'number' && k !== 'ts')
      .sort();
    expect(Object.keys(ROW_DECIMALS).sort()).toEqual(numeric);
    expect(ROW_DECIMALS).toEqual({
      lat: 6,
      lng: 6,
      hAcc: 1,
      speed: 2,
      speedAcc: 2,
      course: 1,
      alt: 1,
      aLonMax: 3,
      aLonMin: 3,
      aLatMax: 3,
      aLatMin: 3,
      jerkMax: 3,
      yawRateMax: 3,
      gravityStability: 3,
      orientationDelta: 3,
      handlingScore: 3,
      gx: 3,
      gy: 3,
      gz: 3,
      lx: 2,
      ly: 2,
      lz: 2,
      lu: 2,
      ld: 2,
      lv: 2,
      lq: 2,
    });
  });

  // One unrounded native value per field, and what it must become.
  test.each([
    ['lat', 47.606212345678, 47.606212],
    ['lng', -122.33304567891234, -122.333046],
    ['hAcc', 4.7812345, 4.8],
    ['speed', 13.416666666, 13.42],
    ['speedAcc', 0.4449999, 0.44],
    ['course', 89.954321, 90],
    ['alt', 52.3456789, 52.3],
    ['aLonMax', 0.123456789, 0.123],
    ['aLonMin', -0.3004999, -0.3],
    ['aLatMax', 0.0995, 0.1],
    ['aLatMin', -0.08765, -0.088],
    ['jerkMax', 1.23456, 1.235],
    ['yawRateMax', 0.21049999, 0.21],
    ['gravityStability', 0.99951, 1],
    ['orientationDelta', 0.0123456, 0.012],
    ['handlingScore', 0.3333333, 0.333],
    ['gx', 0.0123456, 0.012],
    ['lx', -0.0123456, -0.01],
    ['lu', 0.1749999, 0.17],
    ['ld', 0.8800000000000001, 0.88],
    ['lv', 0.4726, 0.47],
    ['lq', 0.99451, 0.99],
    ['gy', -0.93969262, -0.94],
    ['gz', -0.34202014, -0.342],
  ] as const)('%s is kept to its precision', (key, raw, expected) => {
    const out = parseRow({ ...good, [key]: raw });
    expect(out?.[key]).toBe(expected);
  });

  test('integers, booleans and ts are untouched; the sentinels survive; -0 becomes 0', () => {
    const row = { ...good, ts: 1_700_000_000_123, speed: -1, speedAcc: -1, course: -1, hAcc: 9999, lat: 0, lng: 0, gnssValid: false, locked: true, aLonMin: -0.0004 };
    const out = parseRow(row)!;
    expect(out).toMatchObject({ ts: 1_700_000_000_123, speed: -1, speedAcc: -1, course: -1, hAcc: 9999, lat: 0, lng: 0, gnssValid: false, locked: true });
    expect(Object.is(out.aLonMin, 0)).toBe(true);
  });

  test('a rounded value prints with no binary tail (which would undo the compression)', () => {
    const out = parseRow({ ...good, aLonMax: 0.30000000000000004, speed: 0.1 + 0.2, lat: 47.1 + 0.0000001 })!;
    expect(JSON.stringify([out.aLonMax, out.speed, out.lat])).toBe('[0.3,0.3,47.1]');
  });

  test('the caller object is not modified', () => {
    const raw = { ...good, speed: 13.416666 };
    parseRow(raw);
    expect(raw.speed).toBe(13.416666);
  });

});

test('the R2 encodings are accepted: unknown speed/accuracy/course −1, no fix 0/0 + 9999, IMU zeros', () => {
  const row = {
    ...good,
    lat: 0,
    lng: 0,
    hAcc: 9999,
    speed: -1,
    speedAcc: -1,
    course: -1,
    gnssValid: false,
    aLonMax: 0,
    aLonMin: 0,
    aLatMax: 0,
    aLatMin: 0,
    yawRateMax: 0,
    jerkMax: 0,
    gravityStability: 0,
    orientationDelta: 0,
    handlingScore: 0,
  };
  expect(parseRow(row)).toEqual(row);
});

test.each([
  ['a fractional ts', { ts: 1_700_000_000_000.5 }],
  ['a string ts', { ts: '1700000000000' }],
  ['a negative ts', { ts: -1 }],
  ['NaN', { aLonMax: Number.NaN }],
  ['Infinity', { yawRateMax: Number.POSITIVE_INFINITY }],
  ['a string number', { speed: '12' }],
  ['a numeric boolean', { gnssValid: 1 }],
  ['null for a number', { lat: null }],
])('rejects %s', (_label, patch) => {
  expect(parseRow({ ...good, ...patch })).toBeNull();
});

test('rejects a missing key', () => {
  const { handlingScore: _dropped, ...missing } = good;
  expect(parseRow(missing)).toBeNull();
});

test('the gravity direction is optional (an IMU-absent row and an older build send none), and a wrong type rejects the row', () => {
  expect(good).toEqual(expect.objectContaining({ gx: expect.any(Number), gy: expect.any(Number), gz: expect.any(Number) }));
  const { gx: _x, gy: _y, gz: _z, ...none } = good;
  const out = parseRow(none)!;
  expect(out).toEqual(none);
  expect('gx' in out || 'gy' in out || 'gz' in out).toBe(false);
  expect(parseRow({ ...good, gz: '-1' })).toBeNull();
  expect(parseRow({ ...good, gx: Number.NaN })).toBeNull();
});

test('the lift keys are optional (only a lift second sends them), rounded to 2 decimals when sent, never counted as unknown, and a wrong type rejects the row', () => {
  resetUnknownRowKeys();
  expect(parseRow(good)).toEqual(good);
  for (const k of Object.keys(LIFT)) expect(k in parseRow(good)!).toBe(false);
  const raw = { ...good, lx: -0.0123, ly: 0.1934, lz: 0.0468, lu: 0.1712, ld: 0.88, lv: 0.4731, lq: 0.9944 };
  expect(parseRow(raw)).toEqual({ ...good, lx: -0.01, ly: 0.19, lz: 0.05, lu: 0.17, ld: 0.88, lv: 0.47, lq: 0.99 });
  expect(unknownRowKeys()).toBe(0);
  expect(parseRow({ ...good, ...LIFT, lu: '0.17' })).toBeNull();
  expect(parseRow({ ...good, ...LIFT, lq: Number.POSITIVE_INFINITY })).toBeNull();
});

// C0 round 1 (review-C0 C0-m1): unknown keys fail soft. A future native build that adds a field must
// not cost a drive its rows in an older bundle: the key is stripped and counted, the row kept. The
// strict key contract stays pinned where it belongs, in the native text tests and the vectors.
test('an extra key is stripped and counted, and the row is kept', () => {
  resetUnknownRowKeys();
  expect(parseRow({ ...good, heading: 90 })).toEqual(good);
  expect(unknownRowKeys()).toBe(1);
  expect(parseRow({ ...good, heading: 90, pitch: 1 })).toEqual(good);
  expect(unknownRowKeys()).toBe(3);
  resetUnknownRowKeys();
  expect(unknownRowKeys()).toBe(0);
});

test('a known key with a wrong type still rejects the row (only unknown keys are stripped)', () => {
  expect(parseRow({ ...good, heading: 90, speed: '10' })).toBeNull();
});

test.each([null, undefined, 42, 'row', [], [good]])('rejects a non-object: %p', (raw) => {
  expect(parseRow(raw)).toBeNull();
});

test('returns a fresh object, not the payload', () => {
  const raw = { ...good };
  const parsed = parseRow(raw);
  expect(parsed).not.toBe(raw);
});

// A row from an older native build still carries the six retired motion fields: they are unknown
// keys now, so they are stripped and counted, and the row is kept.
test('a row with the retired motion fields parses, without them', () => {
  resetUnknownRowKeys();
  const old = { ...good, frameAligned: true, aLonMean: -0.031, accRms: 0.123, gravX: null, gravY: -0.707, gravZ: -0.707 };
  expect(parseRow(old)).toEqual(good);
  expect(unknownRowKeys()).toBe(6);
  resetUnknownRowKeys();
});

// v3 (plan §6): `mock` rides on the row payload beside the FeatureRow keys.
describe('the mock-location flag', () => {
  test('is kept when present, absent when native did not send it, and never counted as unknown', () => {
    resetUnknownRowKeys();
    expect(parseRow({ ...good, mock: true })).toEqual({ ...good, mock: true });
    expect(parseRow({ ...good, mock: false })).toEqual({ ...good, mock: false });
    expect(parseRow(good)).not.toHaveProperty('mock');
    expect(unknownRowKeys()).toBe(0);
  });

  test('a non-boolean mock rejects the row, like any other known key with a wrong type', () => {
    expect(parseRow({ ...good, mock: 'yes' })).toBeNull();
    expect(parseRow({ ...good, mock: 1 })).toBeNull();
    expect(parseRow({ ...good, mock: null })).toBeNull();
  });

  test('unknown keys are still stripped and counted beside it', () => {
    resetUnknownRowKeys();
    expect(parseRow({ ...good, mock: true, future: 1 })).toEqual({ ...good, mock: true });
    expect(unknownRowKeys()).toBe(1);
  });
});

// README §1: `call` rides on the row payload while a call rings, dials or is connected.
describe('the call state', () => {
  test("'ring' and 'live' survive; absent when native did not send it; never counted as unknown", () => {
    resetUnknownRowKeys();
    expect(parseRow({ ...good, call: 'ring' })).toEqual({ ...good, call: 'ring' });
    expect(parseRow({ ...good, call: 'live', mock: false })).toEqual({ ...good, call: 'live', mock: false });
    expect(parseRow(good)).not.toHaveProperty('call');
    expect(unknownRowKeys()).toBe(0);
  });

  test('any other value rejects the row', () => {
    for (const call of [true, 'yes', 1, null, '', 'LIVE', undefined]) expect(parseRow({ ...good, call })).toBeNull();
  });

  test('a native `exempt` is stripped and counted: only the drive host stamps it', () => {
    resetUnknownRowKeys();
    expect(parseRow({ ...good, exempt: 'nav' })).toEqual(good);
    expect(parseRow({ ...good, exempt: 'restart', call: 'live' })).toEqual({ ...good, call: 'live' });
    expect(unknownRowKeys()).toBe(2);
    resetUnknownRowKeys();
  });
});

// README §3: the `speed` payload, one fix's speed as it lands.
// plan §3.2 (iOS): `seq` rides on the row payload, the row's place in its drive's journal.
describe('the journal seq', () => {
  test('a positive integer survives beside mock and call; absent when native did not send it; never counted as unknown', () => {
    resetUnknownRowKeys();
    expect(parseRow({ ...good, seq: 1 })).toEqual({ ...good, seq: 1 });
    expect(parseRow({ ...good, seq: 43_200, mock: false, call: 'live' })).toEqual({ ...good, seq: 43_200, mock: false, call: 'live' });
    expect(parseRow(good)).not.toHaveProperty('seq');
    expect(unknownRowKeys()).toBe(0);
  });

  test('anything else rejects the row', () => {
    for (const seq of [0, -1, 1.5, '1', null, true, Number.NaN, 2 ** 53, undefined]) expect({ seq, row: parseRow({ ...good, seq }) }).toEqual({ seq, row: null });
  });
});

// round 11 E1 (iOS): `steps`, the pedometer's count for the drive, rides on the row payload.
describe('the step count', () => {
  test('a whole number from 0 survives beside seq, mock and call; absent when native did not send it; never counted as unknown', () => {
    resetUnknownRowKeys();
    expect(parseRow({ ...good, steps: 0 })).toEqual({ ...good, steps: 0 });
    expect(parseRow({ ...good, steps: 1234, seq: 7, mock: false, call: 'ring' })).toEqual({ ...good, steps: 1234, seq: 7, mock: false, call: 'ring' });
    expect(parseRow(good)).not.toHaveProperty('steps');
    expect(unknownRowKeys()).toBe(0);
  });

  test('anything else rejects the row', () => {
    for (const steps of [-1, 1.5, '1', null, true, Number.NaN, 2 ** 53, undefined]) expect({ steps, row: parseRow({ ...good, steps }) }).toEqual({ steps, row: null });
  });
});

describe('parseSpeed', () => {
  const good = { ts: 1_700_000_000_123, speed: 13.4, speedAcc: 0.6, hAcc: 4.5, ageMs: 240 };

  test('accepts the payload as a fresh object, unknowns as -1 included', () => {
    expect(parseSpeed(good)).toEqual(good);
    expect(parseSpeed(good)).not.toBe(good);
    const unknown = { ts: 0, speed: -1, speedAcc: -1, hAcc: -1, ageMs: 0 };
    expect(parseSpeed(unknown)).toEqual(unknown);
  });

  test.each([
    ['null', null],
    ['a string', 'x'],
    ['an array', [1]],
    ['a missing key', { ts: 1, speed: 1, speedAcc: 1, hAcc: 1 }],
    ['an extra key', { ...good, mock: false }],
    ['a fractional ts', { ...good, ts: 1.5 }],
    ['a negative ts', { ...good, ts: -1 }],
    ['a fractional age', { ...good, ageMs: 2.5 }],
    ['a negative age', { ...good, ageMs: -3 }],
    ['a NaN speed', { ...good, speed: Number.NaN }],
    ['an infinite accuracy', { ...good, speedAcc: Number.POSITIVE_INFINITY }],
    ['a string hAcc', { ...good, hAcc: '5' }],
  ])('rejects %s', (_name, raw) => {
    expect(parseSpeed(raw)).toBeNull();
  });
});

// README §3: the `activity` payload, iOS (type, confidence, ts) and Android (plus `exit: true`).
describe('parseActivity', () => {
  test('accepts the iOS and Android shapes as fresh objects', () => {
    const ios = { type: 'walking', confidence: 'medium', ts: 1_700_000_000_123 };
    expect(parseActivity(ios)).toEqual(ios);
    expect(parseActivity(ios)).not.toBe(ios);
    const enter = { type: 'automotive', confidence: 'high', ts: 1_700_000_000_000 };
    expect(parseActivity(enter)).toEqual(enter);
    const exit = { type: 'running', confidence: 'high', ts: 1_700_000_000_000, exit: true };
    expect(parseActivity(exit)).toEqual(exit);
    for (const type of ['automotive', 'walking', 'running', 'cycling', 'stationary', 'unknown']) {
      for (const confidence of ['low', 'medium', 'high']) expect(parseActivity({ type, confidence, ts: 0 })).toEqual({ type, confidence, ts: 0 });
    }
  });

  test('keeps exit only when it is exactly true, and strips every other key', () => {
    expect(parseActivity({ type: 'walking', confidence: 'high', ts: 5, exit: 1 })).toEqual({ type: 'walking', confidence: 'high', ts: 5 });
    expect(parseActivity({ type: 'walking', confidence: 'high', ts: 5, exit: false })).not.toHaveProperty('exit');
    expect(parseActivity({ type: 'walking', confidence: 'high', ts: 5, exit: 'true' })).not.toHaveProperty('exit');
    expect(parseActivity({ type: 'walking', confidence: 'high', ts: 5, extra: 1, startDate: 3 })).toEqual({ type: 'walking', confidence: 'high', ts: 5 });
  });

  test.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 3],
    ['a string', 'walking'],
    ['an array', [{ type: 'walking', confidence: 'high', ts: 1 }]],
    ['a bad type', { type: 'driving', confidence: 'high', ts: 1 }],
    ['a missing type', { confidence: 'high', ts: 1 }],
    ['a bad confidence', { type: 'walking', confidence: 'certain', ts: 1 }],
    ['a missing confidence', { type: 'walking', ts: 1 }],
    ['a fractional ts', { type: 'walking', confidence: 'high', ts: 1.5 }],
    ['a negative ts', { type: 'walking', confidence: 'high', ts: -1 }],
    ['a NaN ts', { type: 'walking', confidence: 'high', ts: Number.NaN }],
    ['an unsafe ts', { type: 'walking', confidence: 'high', ts: 2 ** 60 }],
    ['a string ts', { type: 'walking', confidence: 'high', ts: '1' }],
    ['a missing ts', { type: 'walking', confidence: 'high' }],
  ])('rejects %s', (_label, raw) => {
    expect(parseActivity(raw)).toBeNull();
  });

  test('never throws, even on a hostile object', () => {
    const hostile = Object.create(null) as Record<string, unknown>;
    hostile.type = 'walking';
    expect(() => parseActivity(hostile)).not.toThrow();
    expect(parseActivity(hostile)).toBeNull();
    const throwing = { confidence: 'high', ts: 1, get type(): string {
      throw new Error('boom');
    } };
    expect(parseActivity(throwing)).toBeNull();
  });
});
