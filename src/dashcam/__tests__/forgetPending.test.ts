/** @jest-environment node */
// A forget the DashPal has not confirmed (`dashpal.forgetPending`): asked again over a setup
// connection, confirmed by the DashPal ending it; dropped on R_UNKNOWN_PHONE or after 30 days.
import { createFakeDashcam, type FakeDashcam } from '../__fixtures__/fakeDashcam';
import { createFakeBle, type FakeBle } from '../fakeTransport';
import { completePendingForget, FORGET_PENDING_MAX_MS, holdForgetAttempts, pendingForgetFor } from '../forgetPending';
import { fromHex } from '../protocol';
import { createDashpalSecrets, FORGET_PENDING_SECURE_KEY, type DashpalSecrets, type ForgetPending } from '../secure';
import { createBleTransport, type DashcamTransport } from '../transport';

const CAM = 'a4cf12b3c4d5';
const MAC = [0xa4, 0xcf, 0x12, 0xb3, 0xc4, 0xd5];
const PID = 'A4:CF:12:B3:C4:D5';
const PHONE_ID = '0102030405060708';
const K_PAIR = '42'.repeat(32);
const OTHER_ID = '1112131415161718';
const T0 = 1_791_600_000_000;

const mem = new Map<string, string>();
let secrets: DashpalSecrets;

beforeEach(() => {
  mem.clear();
  secrets = createDashpalSecrets(() => ({
    getItemAsync: async (k: string) => mem.get(k) ?? null,
    setItemAsync: async (k: string, v: string) => void mem.set(k, v),
    deleteItemAsync: async (k: string) => void mem.delete(k),
  }));
});

const pending = (o: Partial<ForgetPending> = {}): ForgetPending => ({ dashcamId: CAM, phoneId: PHONE_ID, kPair: K_PAIR, peripheralId: PID, at: T0, ...o });

function world(o: { known?: boolean } = {}): { ble: FakeBle; cam: FakeDashcam; t: DashcamTransport; clock: { t: number }; errors: string[]; run: (connectMs?: number) => ReturnType<typeof completePendingForget> } {
  const ble = createFakeBle();
  const others = [{ id: Uint8Array.from(fromHex(OTHER_ID)), kPair: Uint8Array.from(fromHex('77'.repeat(32))) }];
  const mine = o.known === false ? [] : [{ id: Uint8Array.from(fromHex(PHONE_ID)), kPair: Uint8Array.from(fromHex(K_PAIR)) }];
  const cam = createFakeDashcam({ ble, id: PID, mac: MAC, phones: [...mine, ...others] });
  const t = createBleTransport(ble, { platform: 'android', setTimer: () => 0, clearTimer: () => {} });
  const clock = { t: T0 + 1000 };
  const errors: string[] = [];
  const run = (connectMs?: number) =>
    completePendingForget(
      { secrets, transport: () => t, now: () => clock.t, sleep: async (ms) => {
          await new Promise<void>((resolve) => setTimeout(resolve, ms));
          clock.t += ms;
        }, onError: (e, ctx) => errors.push(`${ctx}: ${String(e)}`) },
      connectMs === undefined ? {} : { connectMs }
    );
  return { ble, cam, t, clock, errors, run };
}

describe('the secure entry', () => {
  test('round trip; a malformed record reads as none', async () => {
    expect(await secrets.readForgetPending()).toBeNull();
    await secrets.writeForgetPending(pending());
    expect(await secrets.readForgetPending()).toEqual(pending());
    expect(await pendingForgetFor(secrets, CAM)).toEqual(pending());
    expect(await pendingForgetFor(secrets, 'a4cf12b3c4d6')).toBeNull();
    for (const bad of [{ ...pending(), at: 'x' }, { ...pending(), peripheralId: '' }, { ...pending(), kPair: 'zz' }, 'not json']) {
      mem.set(FORGET_PENDING_SECURE_KEY, typeof bad === 'string' ? bad : JSON.stringify(bad));
      expect(await secrets.readForgetPending()).toBeNull();
    }
    await secrets.deleteForgetPending();
    expect(mem.has(FORGET_PENDING_SECURE_KEY)).toBe(false);
  });
});

describe('completing a pending forget', () => {
  test('nothing pending: no transport, no connection', async () => {
    const w = world();
    expect(await w.run()).toBe('none');
    expect(w.ble.calls.some((c) => c.startsWith('connect'))).toBe(false);
  });

  test('the DashPal in range: a session under the forgotten key, COMMAND 4, the DashPal ends the link; the phone is gone from it and the record from the phone', async () => {
    const w = world();
    await secrets.writeForgetPending(pending());
    expect(w.cam.phones.size).toBe(2);
    expect(await w.run()).toBe('done');
    expect(w.cam.received.filter((f) => f.type === 'COMMAND')).toEqual([{ type: 'COMMAND', op: 4, arg: 0 }]);
    expect([...w.cam.phones.keys()]).toEqual([OTHER_ID]);
    expect(mem.has(FORGET_PENDING_SECURE_KEY)).toBe(false);
    expect(w.t.setupLinkUp(PID)).toBe(false);
  });

  test('out of range: kept for later; in range later: done', async () => {
    const w = world();
    await secrets.writeForgetPending(pending());
    w.ble.failNext('connect', { message: 'Peripheral not found' });
    expect(await w.run()).toBe('kept');
    expect(mem.has(FORGET_PENDING_SECURE_KEY)).toBe(true);
    expect(w.cam.phones.size).toBe(2);
    expect(await w.run()).toBe('done');
    expect(w.cam.phones.size).toBe(1);
  });

  test('the DashPal no longer knows the phone (R_UNKNOWN_PHONE): dropped, no COMMAND', async () => {
    const w = world({ known: false });
    await secrets.writeForgetPending(pending());
    expect(await w.run()).toBe('done');
    expect(w.cam.received.some((f) => f.type === 'COMMAND')).toBe(false);
    expect(mem.has(FORGET_PENDING_SECURE_KEY)).toBe(false);
  });

  test('no disconnect after COMMAND 4 (not confirmed): kept, and this phone lets the link go', async () => {
    const w = world();
    w.cam.forgetEnds = false;
    w.cam.autoAnswer = false;
    await secrets.writeForgetPending(pending());
    expect(await w.run()).toBe('kept');
    expect(mem.has(FORGET_PENDING_SECURE_KEY)).toBe(true);
    expect(w.ble.calls).toContain(`disconnect:${PID}`);
    expect(w.t.setupLinkUp(PID)).toBe(false);
  });

  test('another DashPal answering at that peripheral: kept, nothing sent', async () => {
    const w = world();
    await secrets.writeForgetPending(pending({ dashcamId: 'a4cf12b3c4d6' }));
    expect(await w.run()).toBe('kept');
    expect(w.cam.received).toEqual([]);
  });

  test('older than 30 days: dropped without a connection', async () => {
    const w = world();
    await secrets.writeForgetPending(pending());
    w.clock.t = T0 + FORGET_PENDING_MAX_MS + 1;
    expect(await w.run()).toBe('done');
    expect(mem.has(FORGET_PENDING_SECURE_KEY)).toBe(false);
    expect(w.ble.calls.some((c) => c.startsWith('connect'))).toBe(false);
  });

  test('one attempt at a time: a second call joins the first; a setup under way holds them off', async () => {
    const w = world();
    await secrets.writeForgetPending(pending());
    const unhold = holdForgetAttempts(secrets);
    expect(await w.run()).toBe('kept');
    expect(w.ble.calls.some((c) => c.startsWith('connect'))).toBe(false);
    unhold();
    unhold();
    const [a, b] = await Promise.all([w.run(), w.run()]);
    expect([a, b]).toEqual(['done', 'done']);
    expect(w.ble.calls.filter((c) => c.startsWith('connect')).length).toBe(1);
  });
});
