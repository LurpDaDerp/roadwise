import {
  APP_STORE_ID,
  isOutdated,
  parseLookup,
  regionOf,
  STORE_CACHE_KEY,
  STORE_CHECK_MS,
  storeLinks,
  storeRelease,
  type FetchFn,
  type KeyValueStore,
  type StoreDeps,
} from '../storeVersion';

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: async (k) => data[k] ?? null,
    setItem: async (k, v) => {
      data[k] = v;
    },
  };
}

const answer = (results: unknown[]) => ({ ok: true, json: async () => ({ resultCount: results.length, results }) });

function deps(over: Partial<StoreDeps> & { fetch?: FetchFn } = {}): StoreDeps {
  return {
    fetch: jest.fn(async () => answer([{ version: '2.0.2', trackId: 6837878500 }])),
    storage: memoryStore(),
    now: () => 1_000_000_000,
    bundleId: 'com.lurp.safedrive',
    country: 'us',
    ...over,
  };
}

describe('isOutdated', () => {
  test.each<[string | null, string | null, boolean]>([
    ['2.0.1', '2.0.2', true],
    ['2.0.2', '2.0.2', false],
    ['2.0.3', '2.0.2', false], // TestFlight or a release still rolling out: never asked to go back
    ['2.9.0', '2.10.0', true],
    [null, '2.0.2', false],
    ['2.0.1', null, false],
    ['2.0', '2.0.2', false],
    ['2.0.1', '2.1', false],
  ])('%s installed, %s in the store → %s', (installed, store, expected) => expect(isOutdated(installed, store)).toBe(expected));
});

describe('regionOf', () => {
  test.each([
    ['en-US', 'us'],
    ['en_GB', 'gb'],
    ['zh-Hant-TW', 'tw'],
    ['fr', 'us'],
    [undefined, 'us'],
  ])('%s → %s', (locale, region) => expect(regionOf(locale)).toBe(region));
});

describe('parseLookup', () => {
  test('reads the version and the App Store id', () => {
    expect(parseLookup({ results: [{ version: '2.0.2', trackId: 6837878500 }] })).toEqual({ version: '2.0.2', appId: '6837878500' });
  });
  test('no result, or a version it cannot read, is null', () => {
    expect(parseLookup({ resultCount: 0, results: [] })).toBeNull();
    expect(parseLookup({ results: [{ version: '2.0' }] })).toBeNull();
    expect(parseLookup(null)).toBeNull();
    expect(parseLookup('nope')).toBeNull();
  });
  test('a missing id falls back on RoadWise’s', () => {
    expect(parseLookup({ results: [{ version: '2.0.2' }] })?.appId).toBe(APP_STORE_ID);
  });
});

describe('storeRelease', () => {
  test('asks Apple by bundle id and country, and keeps the answer', async () => {
    const d = deps();
    const r = await storeRelease(d);
    expect(r).toEqual({ version: '2.0.2', appId: '6837878500', fetchedAt: 1_000_000_000 });
    const url = (d.fetch as jest.Mock).mock.calls[0][0] as string;
    expect(url).toContain('https://itunes.apple.com/lookup?bundleId=com.lurp.safedrive&country=us');
    expect(JSON.parse((d.storage as ReturnType<typeof memoryStore>).data[STORE_CACHE_KEY] ?? '')).toEqual(r);
  });

  test('a kept answer under 6 h old is used without asking Apple', async () => {
    const kept = { version: '2.0.2', appId: '1', fetchedAt: 1_000_000_000 - STORE_CHECK_MS + 1 };
    const d = deps({ storage: memoryStore({ [STORE_CACHE_KEY]: JSON.stringify(kept) }) });
    expect(await storeRelease(d)).toEqual(kept);
    expect(d.fetch).not.toHaveBeenCalled();
  });

  test('a kept answer 6 h old or more is asked again', async () => {
    const kept = { version: '2.0.1', appId: '1', fetchedAt: 1_000_000_000 - STORE_CHECK_MS };
    const d = deps({ storage: memoryStore({ [STORE_CACHE_KEY]: JSON.stringify(kept) }) });
    expect((await storeRelease(d))?.version).toBe('2.0.2');
    expect(d.fetch).toHaveBeenCalledTimes(1);
  });

  test('a failed lookup falls back on the kept answer, or null', async () => {
    const kept = { version: '2.0.2', appId: '1', fetchedAt: 0 };
    const failing: FetchFn = jest.fn(async () => {
      throw new Error('offline');
    });
    expect(await storeRelease(deps({ fetch: failing, storage: memoryStore({ [STORE_CACHE_KEY]: JSON.stringify(kept) }) }))).toEqual(kept);
    expect(await storeRelease(deps({ fetch: failing }))).toBeNull();
    expect(await storeRelease(deps({ fetch: jest.fn(async () => ({ ok: false, json: async () => ({}) })) }))).toBeNull();
  });

  test('a country with no answer is asked again in the US store', async () => {
    const fetchFn = jest.fn(async (url: string) => (url.includes('country=gb') ? answer([]) : answer([{ version: '2.0.2', trackId: 5 }])));
    const r = await storeRelease(deps({ fetch: fetchFn, country: 'gb' }));
    expect(r?.appId).toBe('5');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[1]?.[0]).toContain('country=us');
  });

  test('a kept answer it cannot read is ignored', async () => {
    const d = deps({ storage: memoryStore({ [STORE_CACHE_KEY]: '{not json' }) });
    expect((await storeRelease(d))?.version).toBe('2.0.2');
  });
});

test('the store links open the App Store app, then the web page', () => {
  expect(storeLinks('6837878500')).toEqual(['itms-apps://apps.apple.com/app/id6837878500', 'https://apps.apple.com/app/id6837878500']);
});
