/**
 * The cached AES-128-GCM cipher the session's frames and the aiming picture's VIEW records use: the
 * same ciphertext and tag as noble's `gcm` when sealing (the sealer's frames byte for byte as
 * `sealRaw`, across a re-key), the same plaintext as noble's `gcm` for every length and AAD, null for any changed byte of the ciphertext, tag, nonce or AAD,
 * the NIST test vector, and the VIEW path in the sealer opening what the dashcam seals.
 */
import { gcm } from '@noble/ciphers/aes';

import { createSealer, DIR_PD, sealRaw, sealView } from '../auth';
import { createGcmOpener, gcmOpen, gcmSeal } from '../crypto';

/** A small deterministic generator, so a failure names its case. */
function bytes(n: number, seed: number): Uint8Array {
  const out = new Uint8Array(n);
  let x = seed * 2654435761 + 1;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

const hex = (h: string): Uint8Array => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)));

test('NIST GCM test case 4 (AES-128, 60-byte plaintext, 20-byte AAD)', () => {
  const key = hex('feffe9928665731c6d6a8f9467308308');
  const nonce = hex('cafebabefacedbaddecaf888');
  const aad = hex('feedfacedeadbeeffeedfacedeadbeefabaddad2');
  const plain = hex(
    'd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39'
  );
  const sealed = hex(
    '42831ec2217774244b7221b784d0d49ce3aa212f2c02a4e035c17e2329aca12e21d514b25466931c7d8f6a5aac84aa051ba30b396a0aac973d58e091' + '5bc94fbc3221a5db94fae95ae7121a47'
  );
  const o = createGcmOpener(key);
  expect(o.open(nonce, aad, sealed)).toEqual(plain);
});

test('every length 0-500 and AAD 0-40: the same as noble, and the seal round-trips', () => {
  const key = bytes(16, 1);
  const o = createGcmOpener(key);
  for (let n = 0; n <= 500; n += n < 40 ? 1 : 13) {
    for (const a of [0, 2, 15, 16, 17, 40]) {
      const nonce = bytes(12, n * 100 + a);
      const aad = bytes(a, n + a + 7);
      const plain = bytes(n, n * 3 + a);
      const sealed = gcm(key, nonce, aad).encrypt(plain);
      expect(o.open(nonce, aad, sealed)).toEqual(plain);
      expect(gcmOpen(key, nonce, aad, sealed)).toEqual(plain);
    }
  }
});

test('a changed byte anywhere, another nonce, AAD or key: null', () => {
  const key = bytes(16, 2);
  const o = createGcmOpener(key);
  const nonce = bytes(12, 3);
  const aad = Uint8Array.from([2, 3]);
  const sealed = gcmSeal(key, nonce, aad, bytes(230, 4));
  for (let i = 0; i < sealed.length; i += 7) {
    const bad = sealed.slice();
    bad[i] = bad[i]! ^ 0x01;
    expect(o.open(nonce, aad, bad)).toBeNull();
  }
  const last = sealed.slice();
  last[last.length - 1] = last[last.length - 1]! ^ 0x80;
  expect(o.open(nonce, aad, last)).toBeNull();
  expect(o.open(bytes(12, 5), aad, sealed)).toBeNull();
  expect(o.open(nonce, Uint8Array.from([2, 1]), sealed)).toBeNull();
  expect(createGcmOpener(bytes(16, 9)).open(nonce, aad, sealed)).toBeNull();
  expect(o.open(nonce, aad, sealed.subarray(0, 15))).toBeNull();
  expect(o.open(nonce.subarray(0, 8), aad, sealed)).toBeNull();
  // still opens the good one after the failures
  expect(o.open(nonce, aad, sealed)).toEqual(bytes(230, 4));
});

test('the sealer opens the dashcam’s VIEW records through it, unaligned and in any order within the window', () => {
  const kdp = bytes(16, 6);
  const sealer = createSealer({ send: bytes(16, 7), recv: kdp });
  const recs = [5, 0, 3, 1].map((ctr) => ({ ctr, rec: [0x01, 1, ctr + 1, 0x80, 10, 0, 0, 0, ...bytes(1 + ctr * 37, ctr)] }));
  for (const { ctr, rec } of recs) {
    const r = sealer.openView(Array.from(sealView(kdp, ctr, rec)));
    expect(r).toEqual({ ok: true, frame: Uint8Array.from(rec) });
  }
  // a replay is refused, a forged one is bad
  expect(sealer.openView(Array.from(sealView(kdp, 3, recs[2]!.rec)))).toEqual({ ok: false, why: 'replay' });
  const forged = Array.from(sealView(kdp, 9, [1, 2, 3]));
  forged[6] = forged[6]! ^ 1;
  expect(sealer.openView(forged)).toEqual({ ok: false, why: 'bad' });
  sealer.dispose();
});

test('seal: the same bytes as noble for every length 0-500 and AAD 0-40, aligned or not', () => {
  const key = bytes(16, 11);
  const c = createGcmOpener(key);
  for (let n = 0; n <= 500; n += n < 40 ? 1 : 13) {
    for (const a of [0, 2, 16, 17, 40]) {
      const nonce = bytes(12, n * 7 + a);
      const aad = bytes(a, n + 3 * a);
      const plain = bytes(n, n + a + 1);
      const want = gcm(key, nonce, aad).encrypt(plain);
      expect(c.seal(nonce, aad, plain)).toEqual(want);
      const off = new Uint8Array(n + 1);
      off.set(plain, 1);
      expect(c.seal(nonce, aad, off.subarray(1))).toEqual(want);
    }
  }
  expect(() => c.seal(bytes(8, 1), new Uint8Array(0), bytes(4, 1))).toThrow();
});

test('the sealer’s frames are sealRaw’s byte for byte, before and after a re-key', () => {
  const send = bytes(16, 21);
  const s = createSealer({ send, recv: bytes(16, 22) }, { firstCounter: 0xfffffff0 });
  for (let i = 0; i < 5; i++) {
    const frame = Array.from(bytes(2 + i * 4, i));
    expect(s.seal(frame)).toEqual(sealRaw(send, DIR_PD, 0xfffffff0 + i, frame));
  }
  const next = { send: bytes(16, 23), recv: bytes(16, 24) };
  s.stage(next);
  s.commit();
  for (let i = 0; i < 3; i++) {
    const frame = Array.from(bytes(20, i + 9));
    expect(s.seal(frame)).toEqual(sealRaw(next.send, DIR_PD, i, frame));
  }
  s.dispose();
});
