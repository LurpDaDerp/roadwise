// The link v2 primitives (docs/BLE_PROTOCOL.md §2.2, §3.3): X25519 (RFC 7748), SHA-256,
// HMAC-SHA-256, HKDF-SHA-256 (RFC 5869) and AES-128-GCM (12-byte nonce, 16-byte tag), over the
// noble libraries (pure JavaScript, audited), plus random bytes and a constant-time compare.
//
// Random bytes come from `globalThis.crypto.getRandomValues`, looked up at each call: Hermes has
// none of its own, and `react-native-get-random-values` (the first import of `index.ts`) installs
// it. noble's own `randomBytes` and `randomSecretKey` are never used here, since noble captures
// `globalThis.crypto` once when its module loads, possibly before the polyfill. A scalar is always
// passed to X25519 explicitly.
import { x25519 } from '@noble/curves/ed25519';
import { gcm, unsafe as aesInternals } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { hmac } from '@noble/hashes/hmac';
import { sha256 as nobleSha256 } from '@noble/hashes/sha2';

export class RandomUnavailableError extends Error {
  constructor() {
    super('no secure random source (crypto.getRandomValues) on this phone');
    this.name = 'RandomUnavailableError';
  }
}

/** `n` random bytes from the platform's secure source, read at call time. Throws when there is none. */
export function randomBytes(n: number): Uint8Array {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (!c || typeof c.getRandomValues !== 'function') throw new RandomUnavailableError();
  const out = new Uint8Array(n);
  c.getRandomValues(out);
  return out;
}

const encoder = new TextEncoder();

/** ASCII / UTF-8 bytes of a label (labels carry no terminator). */
export const utf8 = (s: string): Uint8Array => encoder.encode(s);

export function concat(...parts: ArrayLike<number>[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
}

export const sha256 = (...parts: ArrayLike<number>[]): Uint8Array => nobleSha256(concat(...parts));

export const hmacSha256 = (key: Uint8Array, ...parts: ArrayLike<number>[]): Uint8Array => hmac(nobleSha256, key, concat(...parts));

export const hkdfSha256 = (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Uint8Array => hkdf(nobleSha256, ikm, salt, info, length);

/** The X25519 public key of a 32-byte private scalar (clamped by X25519 itself). */
export const x25519Public = (priv: Uint8Array): Uint8Array => x25519.getPublicKey(priv);

/** The shared secret, or null when the peer's key is refused (a low-order point: an all-zero result). */
export function x25519Shared(priv: Uint8Array, peer: Uint8Array): Uint8Array | null {
  if (peer.length !== 32) return null;
  try {
    const z = x25519.getSharedSecret(priv, peer);
    return z.every((b) => b === 0) ? null : z;
  } catch {
    return null;
  }
}

/** AES-128-GCM: ciphertext followed by the 16-byte tag. */
export const gcmSeal = (key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plain: Uint8Array): Uint8Array => gcm(key, nonce, aad).encrypt(plain);

/** AES-128-GCM open of ciphertext + tag; null when the tag does not verify. */
export function gcmOpen(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Uint8Array | null {
  if (sealed.length < 16) return null;
  try {
    return gcm(key, nonce, aad).decrypt(sealed);
  } catch {
    return null;
  }
}

/**
 * AES-128-GCM for many short messages under one key (the aiming picture's VIEW records, up to
 * hundreds a second, and the frames a session seals and opens): the AES round keys and an 8-bit
 * GHASH table (16 x 256 entries of H times each byte at each position) are computed once per key, so
 * each message costs its CTR blocks and 16 table lookups per GHASH block. noble's `gcm()` rebuilds
 * both for every message. The same result as `gcmSeal` and `gcmOpen` (the tests hold them equal);
 * the tag is compared in constant time.
 */
export interface GcmOpener {
  /** Open ciphertext + 16-byte tag under a 12-byte nonce and `aad`; null when the tag does not verify. */
  open(nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Uint8Array | null;
  /** Seal `plain` under a 12-byte nonce and `aad`: ciphertext + 16-byte tag. */
  seal(nonce: Uint8Array, aad: Uint8Array, plain: Uint8Array): Uint8Array;
  /** The round keys and the table zeroed. */
  dispose(): void;
}

const be32 = (b: Uint8Array, i: number): number => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;

export function createGcmOpener(key: Uint8Array): GcmOpener {
  const xk = aesInternals.expandKeyLE(key);
  const h = aesInternals.ctr32(xk, false, new Uint8Array(16), new Uint8Array(16));
  // H x^k for k = 0..127 (bit k of a block, counted from the first byte's top bit), GCM's bit order.
  const dbl = new Uint32Array(128 * 4);
  let v0 = be32(h, 0);
  let v1 = be32(h, 4);
  let v2 = be32(h, 8);
  let v3 = be32(h, 12);
  h.fill(0);
  for (let k = 0; k < 128; k++) {
    dbl[k * 4] = v0;
    dbl[k * 4 + 1] = v1;
    dbl[k * 4 + 2] = v2;
    dbl[k * 4 + 3] = v3;
    const lsb = v3 & 1;
    v3 = ((v3 >>> 1) | (v2 << 31)) >>> 0;
    v2 = ((v2 >>> 1) | (v1 << 31)) >>> 0;
    v1 = ((v1 >>> 1) | (v0 << 31)) >>> 0;
    v0 = v0 >>> 1;
    if (lsb) v0 = (v0 ^ 0xe1000000) >>> 0;
  }
  v0 = v1 = v2 = v3 = 0;
  // table[(pos * 256 + byte) * 4 ..]: H times the block holding only `byte` at `pos` (linear in the byte).
  const table = new Uint32Array(16 * 256 * 4);
  for (let pos = 0; pos < 16; pos++) {
    const base = pos * 1024;
    for (let b = 1; b < 256; b++) {
      const low = b & -b;
      const bit = pos * 8 + (7 - (31 - Math.clz32(low)));
      const prev = base + ((b & (b - 1)) << 2);
      const at = base + (b << 2);
      for (let w = 0; w < 4; w++) table[at + w] = table[prev + w]! ^ dbl[bit * 4 + w]!;
    }
  }
  dbl.fill(0);
  const s = new Uint32Array(4);
  const y = new Uint32Array(4);

  /** s = (s ^ x) * H */
  function mix(x0: number, x1: number, x2: number, x3: number): void {
    y[0] = s[0]! ^ x0;
    y[1] = s[1]! ^ x1;
    y[2] = s[2]! ^ x2;
    y[3] = s[3]! ^ x3;
    let z0 = 0;
    let z1 = 0;
    let z2 = 0;
    let z3 = 0;
    for (let pos = 0; pos < 16; pos++) {
      const at = (pos * 256 + ((y[pos >> 2]! >>> (24 - 8 * (pos & 3))) & 0xff)) * 4;
      z0 ^= table[at]!;
      z1 ^= table[at + 1]!;
      z2 ^= table[at + 2]!;
      z3 ^= table[at + 3]!;
    }
    s[0] = z0;
    s[1] = z1;
    s[2] = z2;
    s[3] = z3;
  }

  /** a partial last block, zero-padded */
  const last = new Uint8Array(16);

  /** GHASH over `data`, zero-padded to whole blocks. */
  function absorb(data: Uint8Array): void {
    const n = data.length;
    const whole = n - (n % 16);
    for (let i = 0; i < whole; i += 16) mix(be32(data, i), be32(data, i + 4), be32(data, i + 8), be32(data, i + 12));
    if (whole < n) {
      last.fill(0);
      last.set(data.subarray(whole));
      mix(be32(last, 0), be32(last, 4), be32(last, 8), be32(last, 12));
    }
  }

  /** The tag's mask E(J0) xor'ed with GHASH's result, byte `i`. */
  const tagByte = (mask: Uint8Array, i: number): number => (mask[i]! ^ ((s[i >> 2]! >>> (24 - 8 * (i & 3))) & 0xff)) & 0xff;

  /** E(J0) for `nonce` (J0 = nonce || 0x00000001). */
  function tagMask(nonce: Uint8Array): Uint8Array {
    const j = new Uint8Array(16);
    j.set(nonce);
    j[15] = 1;
    return aesInternals.ctr32(xk, false, j, new Uint8Array(16));
  }

  /** The CTR keystream from counter 2 over `data` (its 32-bit view needs a 4-aligned offset). */
  function ctr(nonce: Uint8Array, data: Uint8Array): Uint8Array {
    const c = new Uint8Array(16);
    c.set(nonce);
    c[15] = 2;
    return aesInternals.ctr32(xk, false, c, data);
  }

  const aligned = (b: Uint8Array): boolean => b.byteOffset % 4 === 0;

  return {
    open(nonce, aad, sealed) {
      if (nonce.length !== 12 || sealed.length < 16) return null;
      const n = sealed.length - 16;
      // read in place when aligned for the CTR's 32-bit view, else a copy of its own
      const own = !aligned(sealed);
      const data = own ? sealed.slice(0, n) : sealed.subarray(0, n);
      s.fill(0);
      absorb(aad);
      absorb(data);
      mix(0, (aad.length * 8) >>> 0, 0, (n * 8) >>> 0);
      const mask = tagMask(nonce);
      let d = 0;
      for (let i = 0; i < 16; i++) d |= tagByte(mask, i) ^ sealed[n + i]!;
      mask.fill(0);
      s.fill(0);
      y.fill(0);
      last.fill(0);
      if (d !== 0) {
        if (own) data.fill(0);
        return null;
      }
      const out = ctr(nonce, data);
      if (own) data.fill(0);
      return out;
    },
    seal(nonce, aad, plain) {
      if (nonce.length !== 12) throw new Error('a GCM nonce is 12 bytes');
      const n = plain.length;
      const out = new Uint8Array(n + 16);
      if (n > 0) out.set(ctr(nonce, aligned(plain) ? plain : plain.slice()));
      s.fill(0);
      absorb(aad);
      absorb(out.subarray(0, n));
      mix(0, (aad.length * 8) >>> 0, 0, (n * 8) >>> 0);
      const mask = tagMask(nonce);
      for (let i = 0; i < 16; i++) out[n + i] = tagByte(mask, i);
      mask.fill(0);
      s.fill(0);
      y.fill(0);
      last.fill(0);
      return out;
    },
    dispose() {
      xk.fill(0);
      table.fill(0);
    },
  };
}

/** Equal length and bytes, in time that depends only on the length. */
export function ctEqual(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= (a[i]! ^ b[i]!) & 0xff;
  return d === 0;
}

/** Overwrite a secret buffer with zeros (best effort: JavaScript may hold copies). */
export function wipe(b: Uint8Array | null | undefined): void {
  b?.fill(0);
}
