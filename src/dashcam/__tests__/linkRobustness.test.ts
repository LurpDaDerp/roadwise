// The DashPal link never gets stuck (2026-12-05 brief, task 1): for each connect, disconnect and edge
// case, the transport on the fake BLE stack and the fake dashcam either links again by itself or
// keeps a retry armed, and nothing waits for ever on a native call. Each test fails if the phone
// could stay "connected", "connecting" or "not in range" for good while the DashPal is reachable.
import { createPausableTimerBase } from '@/lib/__fixtures__/pausableTimers';
import { createPumpedTimers } from '@/lib/timers';

import { createFakeDashcam, type FakeDashcam } from '../__fixtures__/fakeDashcam';
import { DIR_DP, sealRaw, sealView } from '../auth';
import { createFakeBle, type FakeBle } from '../fakeTransport';
import type { BluetoothState, RepairCause } from '../link';
import { AUTH_CHAR, encodeTx, INFO_CHAR, PAIRING_NEW, toHex, type DashcamInfo } from '../protocol';
import {
  BACKOFF_MAX_MS,
  createBleTransport,
  DIRECT_CONNECT_MS,
  IOS_FAULT_RETRY_MAX_MS,
  OP_TIMEOUT_MS,
  PRIORITY_BALANCED,
  PRIORITY_HIGH,
  SESSION_MS,
  SOFT_REPAIR_EVERY_MS,
  SOFT_REPAIR_FIRST_MS,
  type DashcamTransport,
  type TransportSink,
  type TransportTarget,
} from '../transport';

const PID = 'A4:CF:12:B3:C4:D5';
const MAC = [0xa4, 0xcf, 0x12, 0xb3, 0xc4, 0xd5];
const PHONE_ID = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
const K = new Uint8Array(32).fill(0x42);
const TARGET: TransportTarget = { peripheralId: PID, dashcamId: 'a4cf12b3c4d5', auth: { phoneId: toHex(PHONE_ID), kPair: toHex(K) } };
const SETUP_ID = 'A4:CF:12:00:00:01';

function timers() {
  let t = 0;
  let seq = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => {
      seq += 1;
      pending.set(seq, { at: t + ms, fn });
      return seq;
    },
    clearTimer: (h: unknown) => void pending.delete(h as number),
    pending: () => pending.size,
    async advance(ms: number) {
      const end = t + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, p]) => p.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        t = due[1].at;
        due[1].fn();
        await flush();
      }
      t = end;
      await flush();
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 120; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};

function sink() {
  const log: string[] = [];
  const s: TransportSink = {
    setBluetooth: (st: BluetoothState) => log.push(`bt:${st}`),
    connecting: () => log.push('connecting'),
    infoRead: (i: DashcamInfo) => {
      log.push(`info:${i.dashcamId}`);
      return true;
    },
    linkUp: () => log.push('up'),
    linkDown: () => log.push('down'),
    needsRepair: (c: RepairCause) => log.push(`repair:${c}`),
    unverified: () => log.push('unverified'),
    frame: () => {},
  };
  return { s, log };
}

interface Rig {
  ble: FakeBle;
  cam: FakeDashcam;
  t: DashcamTransport;
  clock: ReturnType<typeof timers>;
  k: ReturnType<typeof sink>;
}

function rig(platform: 'ios' | 'android' = 'android', o: { ble?: FakeBle; cam?: FakeDashcam } = {}): Rig {
  const ble = o.ble ?? createFakeBle();
  const cam = o.cam ?? createFakeDashcam({ ble, id: PID, mac: MAC, phones: [{ id: PHONE_ID, kPair: K }] });
  const clock = timers();
  const t = createBleTransport(ble, { platform, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  return { ble, cam, t, clock, k: sink() };
}

async function up(r: Rig, platform: 'ios' | 'android' = 'android'): Promise<void> {
  r.t.attach(r.k.s);
  r.t.setTarget(TARGET);
  await r.t.start();
  if (platform === 'ios') r.ble.setState('on');
  await flush();
  expect(r.t.linked()).toBe(true);
}

const count = (r: Rig, call: string) => r.ble.calls.filter((c) => c === call).length;
const directs = (r: Rig) => count(r, `connect:${PID}`);
const autos = (r: Rig) => count(r, `connect:${PID}:auto`);

describe('out of range and back', () => {
  test('Android: a dropped link connects directly at once, falls back to autoConnect after DIRECT_CONNECT_MS, and links the moment the DashPal is back', async () => {
    const r = rig('android');
    await up(r);
    r.ble.connectMode.set(PID, 'hang');
    r.ble.drop(PID);
    await flush();
    expect(r.t.linked()).toBe(false);
    expect(directs(r)).toBe(2);
    expect(r.k.log.at(-1)).toBe('connecting');
    await r.clock.advance(DIRECT_CONNECT_MS);
    expect(autos(r)).toBe(1);
    // An hour out of range: one pending autoConnect, nothing hammering, still "connecting".
    await r.clock.advance(3_600_000);
    expect(autos(r)).toBe(1);
    expect(directs(r)).toBe(2);
    expect(r.k.log.at(-1)).toBe('connecting');
    // Back in range: the pending connect completes and the session follows with no timer at all.
    r.ble.completeConnect(PID);
    await flush();
    expect(r.t.linked()).toBe(true);
  });

  test('Android: RoadWise coming to the front while autoConnect waits starts a direct connect, which links within a second of the DashPal advertising', async () => {
    const r = rig('android');
    await up(r);
    r.ble.connectMode.set(PID, 'hang');
    r.ble.drop(PID);
    await flush();
    await r.clock.advance(DIRECT_CONNECT_MS);
    expect(autos(r)).toBe(1);
    const before = directs(r);
    r.t.retryNow();
    await flush();
    expect(directs(r)).toBe(before + 1);
    r.ble.completeConnect(PID);
    await flush();
    expect(r.t.linked()).toBe(true);
    // a retryNow while linked, or while the direct connect still runs, changes nothing
    r.t.retryNow();
    await flush();
    expect(directs(r)).toBe(before + 1);
  });

  test('iOS: a dropped link leaves one pending connect, which never times out and links when the DashPal is back', async () => {
    const r = rig('ios');
    await up(r, 'ios');
    r.ble.connectMode.set(PID, 'hang');
    r.ble.drop(PID);
    await r.clock.advance(3_600_000);
    expect(directs(r)).toBe(2);
    expect(r.clock.pending()).toBe(0);
    r.ble.completeConnect(PID);
    await flush();
    expect(r.t.linked()).toBe(true);
  });
});

describe('a DashPal that reboots or goes quiet', () => {
  test('a reboot while linked (supervision timeout, then a fresh boot): reconnects and proves a new session', async () => {
    const r = rig('android');
    await up(r);
    const firstNc = r.cam.conn()!.nc;
    r.ble.drop(PID, { status: 8 });
    await flush();
    expect(r.t.linked()).toBe(true);
    expect(r.cam.conn()!.nc).not.toEqual(firstNc);
    expect(r.cam.conn()!.state).toBe('up');
  });

  test('recycle (the link found it up but dead): drops the connection and links again; nothing while not up', async () => {
    const r = rig('android');
    await up(r);
    const before = directs(r);
    r.t.recycle('no answer to STATE');
    expect(r.t.linked()).toBe(false);
    await r.clock.advance(1000);
    expect(directs(r)).toBe(before + 1);
    expect(r.t.linked()).toBe(true);
    r.t.setTarget(null);
    await flush();
    r.t.recycle('late');
    await r.clock.advance(60_000);
    expect(directs(r)).toBe(before + 1);
  });
});

describe('forgetting', () => {
  test('the DashPal forgets the phone (R_UNKNOWN_PHONE): never halted, retried 30 s then every 60 s for hours, at once from the front, and linked once it knows the phone again', async () => {
    const r = rig('android');
    await up(r);
    r.cam.phones.clear();
    r.ble.drop(PID);
    await flush();
    expect(r.k.log).toContain('repair:unknown_phone');
    const at = directs(r);
    await r.clock.advance(SOFT_REPAIR_FIRST_MS + 3 * 3600_000);
    expect(directs(r) - at).toBeGreaterThanOrEqual(180);
    r.cam.phones.set(toHex(PHONE_ID), K);
    r.t.retryNow();
    await flush();
    expect(r.t.linked()).toBe(true);
    expect(SOFT_REPAIR_EVERY_MS).toBe(60_000);
  });

  test('the phone forgets the DashPal (a null target): the connection goes and nothing reconnects', async () => {
    const r = rig('android');
    await up(r);
    r.t.setTarget(null);
    await flush();
    const n = directs(r) + autos(r);
    await r.clock.advance(3_600_000);
    expect(directs(r) + autos(r)).toBe(n);
    expect(r.ble.connected.has(PID)).toBe(false);
  });
});

describe('Bluetooth and permission', () => {
  for (const platform of ['android', 'ios'] as const) {
    test(`${platform}: Bluetooth off drops the link and every op in flight (setup ones too) at once; nothing connects while off; on again links`, async () => {
      const r = rig(platform);
      await up(r, platform);
      await r.t.setupConnect(SETUP_ID).catch(() => {});
      r.ble.hangNext(`read:${INFO_CHAR}`);
      let settled = false;
      void r.t
        .readInfo(SETUP_ID)
        .catch(() => null)
        .then(() => (settled = true));
      await flush();
      r.ble.setState(platform === 'android' ? 'turning_off' : 'off');
      r.ble.setState('off');
      await flush();
      expect(settled).toBe(true);
      expect(r.t.linked()).toBe(false);
      const n = directs(r) + autos(r);
      await r.clock.advance(600_000);
      expect(directs(r) + autos(r)).toBe(n);
      if (platform === 'android') r.ble.setState('turning_on');
      r.ble.setState('on');
      await flush();
      expect(r.t.linked()).toBe(true);
    });

    test(`${platform}: permission revoked (unauthorized) and granted again links with no restart`, async () => {
      const r = rig(platform);
      await up(r, platform);
      r.ble.setState('unauthorized');
      await flush();
      expect(r.t.linked()).toBe(false);
      await r.clock.advance(120_000);
      r.ble.setState('on');
      await flush();
      expect(r.t.linked()).toBe(true);
    });
  }
});

describe('RoadWise in the background, killed, restarted', () => {
  test('Android with JS timers paused: a backoff retry fires from the next BLE event or row (a pump) and links', async () => {
    const base = createPausableTimerBase();
    const timersP = createPumpedTimers(base);
    const ble = createFakeBle();
    createFakeDashcam({ ble, id: PID, mac: MAC, phones: [{ id: PHONE_ID, kPair: K }] });
    const t = createBleTransport(ble, {
      platform: 'android',
      now: base.now,
      setTimer: (fn, ms) => timersP.setTimeout(fn, ms),
      clearTimer: (h) => timersP.clearTimeout(h),
      pump: () => timersP.pump(),
    });
    t.attach(sink().s);
    t.setTarget(TARGET);
    await t.start();
    await flush();
    expect(t.linked()).toBe(true);
    base.pause(true);
    ble.connectMode.set(PID, 'reject');
    ble.drop(PID);
    await flush();
    expect(t.linked()).toBe(false);
    ble.connectMode.delete(PID);
    base.advance(BACKOFF_MAX_MS);
    await flush();
    expect(t.linked()).toBe(false);
    timersP.pump();
    await flush();
    expect(t.linked()).toBe(true);
  });

  test('killed during a session and started again: the new process links with a fresh session', async () => {
    const first = rig('android');
    await up(first);
    // The process dies: Android closes its GATT client, the DashPal sees the link go.
    first.t.setTarget(null);
    await flush();
    const second = rig('android', { ble: first.ble, cam: first.cam });
    await up(second);
    expect(second.cam.conn()!.state).toBe('up');
  });
});

describe('two phones for one DashPal', () => {
  test('a DashPal with both links taken drops every new connection at once: retried for ever within the ceiling, linked once a slot frees', async () => {
    const r = rig('android');
    let full = true;
    // the DashPal terminates the third link as soon as it is up: it drops during the handshake
    const w0 = r.ble.onWrite;
    r.ble.onWrite = async (w) => {
      if (full && w.characteristic === AUTH_CHAR) {
        r.ble.drop(w.id);
        throw new Error('Device disconnected');
      }
      await w0?.(w);
    };
    r.t.attach(r.k.s);
    r.t.setTarget(TARGET);
    await r.t.start();
    await flush();
    expect(r.t.linked()).toBe(false);
    for (let i = 0; i < 20; i++) {
      const before = directs(r);
      await r.clock.advance(BACKOFF_MAX_MS + DIRECT_CONNECT_MS);
      expect(directs(r)).toBeGreaterThan(before);
    }
    full = false;
    await r.clock.advance(BACKOFF_MAX_MS + DIRECT_CONNECT_MS);
    expect(r.t.linked()).toBe(true);
  });
});

describe('a GATT call that never returns', () => {
  for (const [what, call] of [
    ['service discovery', 'retrieveServices'],
    ['the INFO read', `read:${INFO_CHAR}`],
    ['the AUTH write', `write:${AUTH_CHAR}`],
    ['the TX subscription', 'startNotification'],
  ] as const) {
    test(`${what} hangs: the connection is dropped within ${OP_TIMEOUT_MS / 1000} s and the next one links`, async () => {
      const r = rig('android');
      r.ble.hangNext(call);
      r.t.attach(r.k.s);
      r.t.setTarget(TARGET);
      await r.t.start();
      await flush();
      expect(r.t.linked()).toBe(false);
      await r.clock.advance(OP_TIMEOUT_MS + BACKOFF_MAX_MS);
      expect(r.t.linked()).toBe(true);
    });
  }

  test('a write that hangs after the link is up: the link is dropped within OP_TIMEOUT_MS, the writes queued behind it fail at once, and the next connection links', async () => {
    const r = rig('android');
    r.t.attach(r.k.s);
    r.t.setTarget(TARGET);
    await r.t.start();
    await r.clock.advance(1000);
    expect(r.t.linked()).toBe(true);
    r.ble.hangNext('writeWithoutResponse');
    const stuck = r.t.write([1, 2, 3], { withResponse: false });
    const behind = [0, 1, 2, 3, 4].map(() => r.t.write([4, 5, 6], { withResponse: false }));
    const settled: string[] = [];
    for (const p of [stuck, ...behind]) p.then(() => settled.push('ok'), () => settled.push('failed'));
    await flush();
    expect(settled).toEqual([]);
    await r.clock.advance(OP_TIMEOUT_MS);
    await flush();
    expect(r.t.linked()).toBe(false);
    expect(settled).toEqual(['failed', 'failed', 'failed', 'failed', 'failed', 'failed']);
    await r.clock.advance(BACKOFF_MAX_MS + DIRECT_CONNECT_MS);
    expect(r.t.linked()).toBe(true);
  });

  test('an op left hanging by a dead connection never delays the next handshake: it runs at once, inside the DashPal’s 5 s', async () => {
    const r = rig('android');
    r.ble.hangNext(`write:${AUTH_CHAR}`);
    r.t.attach(r.k.s);
    r.t.setTarget(TARGET);
    await r.t.start();
    await flush();
    // the session bound (5 s) gives up on the hung write; the retry comes 1 s later
    await r.clock.advance(SESSION_MS);
    expect(r.t.linked()).toBe(false);
    await r.clock.advance(1000);
    expect(r.t.linked()).toBe(true);
    expect(r.clock.now()).toBeLessThan(OP_TIMEOUT_MS);
  });

  test('a direct connect that never answers is bounded; so is the autoConnect fallback’s close, and the setup’s disconnect and stopScan', async () => {
    const r = rig('android');
    await up(r);
    // setup disconnect never answering
    await r.t.setupConnect(SETUP_ID);
    r.ble.hangNext('disconnect');
    let closed = false;
    void r.t
      .disconnect(SETUP_ID)
      .catch(() => {})
      .then(() => (closed = true));
    await r.clock.advance(OP_TIMEOUT_MS);
    expect(closed).toBe(true);
    // stopScan never answering
    const scan = await r.t.scan({ services: [PAIRING_NEW], seconds: 10, onHit: () => {} });
    r.ble.hangNext('stopScan');
    let stopped = false;
    void scan.stop().then(() => (stopped = true));
    await r.clock.advance(OP_TIMEOUT_MS);
    expect(stopped).toBe(true);
    // the direct connect hanging, then its close hanging: still on to autoConnect
    r.ble.connectMode.set(PID, 'hang');
    r.ble.drop(PID);
    await flush();
    r.ble.hangNext('disconnect');
    await r.clock.advance(DIRECT_CONNECT_MS + OP_TIMEOUT_MS);
    expect(autos(r)).toBe(1);
    r.ble.completeConnect(PID);
    await flush();
    expect(r.t.linked()).toBe(true);
  });
});

describe('slow service discovery on Android', () => {
  test('high connection priority before discovery; discovery past the DashPal’s 5 s: it drops the link, the phone retries at once-ish and links when discovery is quick', async () => {
    const r = rig('android');
    r.ble.hangNext('retrieveServices');
    r.t.attach(r.k.s);
    r.t.setTarget(TARGET);
    await r.t.start();
    await flush();
    const calls = r.ble.calls;
    expect(calls.indexOf(`requestConnectionPriority:${PID}:${PRIORITY_HIGH}`)).toBeLessThan(calls.indexOf(`retrieveServices:${PID}`));
    await r.clock.advance(5000);
    r.ble.drop(PID); // the DashPal's unauthenticated deadline
    await flush();
    await r.clock.advance(1000);
    if (!r.t.linked()) throw new Error(r.ble.calls.slice(-12).join(' | '));
    expect(r.t.linked()).toBe(true);
    expect(r.clock.now()).toBeLessThan(7000);
    expect(calls.at(-1)).toBe(`requestConnectionPriority:${PID}:${PRIORITY_BALANCED}`);
  });
});

describe('a disconnect at the wrong moment', () => {
  test('during the connect (Android direct connect pending): the stray event changes nothing; the connect still links', async () => {
    const r = rig('android');
    r.ble.connectMode.set(PID, 'hang');
    r.t.attach(r.k.s);
    r.t.setTarget(TARGET);
    await r.t.start();
    await flush();
    r.ble.drop(PID);
    await flush();
    r.ble.completeConnect(PID);
    await flush();
    expect(r.t.linked()).toBe(true);
  });

  test('during the handshake, on both platforms: reconnects (iOS at once, Android within the backoff)', async () => {
    for (const platform of ['ios', 'android'] as const) {
      const r = rig(platform);
      let dropped = false;
      const w0 = r.ble.onWrite;
      r.ble.onWrite = async (w) => {
        await w0?.(w);
        if (!dropped && w.characteristic === AUTH_CHAR) {
          dropped = true;
          r.ble.drop(PID);
        }
      };
      r.t.attach(r.k.s);
      r.t.setTarget(TARGET);
      await r.t.start();
      if (platform === 'ios') r.ble.setState('on');
      await flush();
      await r.clock.advance(platform === 'ios' ? 0 : 1000);
      expect(r.t.linked()).toBe(true);
    }
  });

  test('during the re-aim picture: the listener goes, the priority is not left high on the next link, and a late VIEW record of the old session reaches nobody', async () => {
    const r = rig('android');
    await up(r);
    const records: number[][] = [];
    await r.t.subscribePairedView((rec) => records.push(Array.from(rec)));
    expect(r.ble.calls.at(-1)).toBe(`requestConnectionPriority:${PID}:${PRIORITY_HIGH}`);
    const oldKdp = r.cam.conn()!.kdp!;
    r.ble.drop(PID);
    await flush();
    expect(r.t.linked()).toBe(true);
    expect(r.ble.calls.at(-1)).toBe(`requestConnectionPriority:${PID}:${PRIORITY_BALANCED}`);
    r.ble.notifyView(PID, Array.from(sealView(oldKdp, 0, [1, 1, 1, 0, 1, 0, 0, 0, 9])));
    r.ble.notifyView(PID, Array.from(sealView(r.cam.conn()!.kdp!, 0, [1, 1, 1, 0, 1, 0, 0, 0, 9])));
    expect(records).toEqual([]);
  });
});

describe('late callbacks after a teardown', () => {
  test('a TX frame sealed under the previous session is dropped after the reconnect; the new session carries on', async () => {
    const r = rig('android');
    const frames: number[][] = [];
    r.t.attach({ ...r.k.s, frame: (b) => frames.push(b) });
    r.t.setTarget(TARGET);
    await r.t.start();
    await flush();
    const oldKdp = r.cam.conn()!.kdp!;
    r.ble.drop(PID);
    await flush();
    expect(r.t.linked()).toBe(true);
    r.ble.notify(PID, Array.from(sealRaw(oldKdp, DIR_DP, 40, encodeTx({ type: 'STATUS', uptimeMs: 1, state: 3, flags: 0, fpsX10: 1, tempC: 1, bondCount: 1 }))));
    expect(frames).toEqual([]);
    r.cam.notify({ type: 'STATUS', uptimeMs: 2, state: 3, flags: 0, fpsX10: 1, tempC: 1, bondCount: 1 });
    expect(frames).toHaveLength(1);
    expect(r.t.linked()).toBe(true);
  });

  test('a connect callback that lands after the target was dropped hangs up that connection', async () => {
    const r = rig('android');
    r.ble.connectMode.set(PID, 'hang');
    r.t.attach(r.k.s);
    r.t.setTarget(TARGET);
    await r.t.start();
    await flush();
    r.t.setTarget(null);
    await flush();
    r.ble.connectMode.delete(PID);
    // ble-manager answering the cancelled connect anyway
    r.ble.completeConnect(PID);
    await flush();
    expect(r.t.linked()).toBe(false);
  });
});

describe('the reconnect backoff', () => {
  test('retries for ever within the ceiling (15 s Android, 8 s iOS) and links on the first try after the DashPal is fine again', async () => {
    for (const platform of ['android', 'ios'] as const) {
      const r = rig(platform);
      r.ble.connectMode.set(PID, 'reject');
      r.t.attach(r.k.s);
      r.t.setTarget(TARGET);
      await r.t.start();
      if (platform === 'ios') r.ble.setState('on');
      await flush();
      const ceiling = platform === 'ios' ? IOS_FAULT_RETRY_MAX_MS : BACKOFF_MAX_MS;
      await r.clock.advance(60_000);
      for (let i = 0; i < 240; i++) {
        const before = directs(r);
        await r.clock.advance(ceiling);
        expect(directs(r)).toBeGreaterThan(before);
      }
      r.ble.connectMode.delete(PID);
      await r.clock.advance(ceiling);
      expect(r.t.linked()).toBe(true);
    }
  });
});
