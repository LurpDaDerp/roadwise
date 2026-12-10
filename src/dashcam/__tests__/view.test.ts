/**
 * The aiming picture's reassembly on the phone (docs/BLE_PROTOCOL.md §3.4): the firmware's v3 VIEW
 * vectors byte for byte, and the rules for records out of place, a third image, the wrap, a stream
 * starting again and the zeroed buffers; the header's orientation byte; the base64 the screen's URI uses.
 */
import vectors from '../__fixtures__/ble_vectors.json';
import { DIR_VIEW, openRaw, sealView } from '../auth';
import { sha256 } from '../crypto';
import { fromHex } from '../protocol';
import { jpegHeaderLength } from '../jpeg';
import { createViewAssembler, fastBase64, jpegDataUri, toBase64, viewOrient, VIEW_MAX_JPEG, VIEW_SLOTS } from '../view';

interface ChunkVector {
  desc: string;
  mtu: number;
  frame: number;
  data_max: number;
  jpeg_len: number;
  jpeg: string;
  records: string[];
}
/** The firmware's compact-picture vectors: a stream of whole and compact pictures, and its records sealed. */
interface CompactVector {
  desc: string;
  mtu: number;
  data_max: number;
  hdr_len: number;
  hdr_seed: number;
  images: { frame: number; kind: number; jpeg_len: number; total: number; jpeg: string; records: string[]; sha256: string }[];
  sealed: { frame: number; ctr: number; record: string; wire: string }[];
}
const v3 = vectors as unknown as { v3: { view: { chunks: ChunkVector[]; compact: CompactVector[] }; session_after_pair: { k_dp: string } } };
const v3view = v3.v3.view;
const chunks = v3view.chunks;
const compact = v3view.compact;

const toHexStr = (b: ArrayLike<number>): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** A record as the dashcam builds it. */
function record(frame: number, total: number, offset: number, data: number[]): number[] {
  return [0x01, 0x01, frame, 0, total & 0xff, total >> 8, offset & 0xff, offset >> 8, ...data];
}
/** An image cut into records of `n` data bytes. */
function cut(frame: number, jpeg: number[], n: number): number[][] {
  const out: number[][] = [];
  for (let o = 0; o < jpeg.length; o += n) out.push(record(frame, jpeg.length, o, jpeg.slice(o, o + n)));
  return out;
}
declare function btoa(s: string): string;
const bytes = (len: number, seed = 1): number[] => Array.from({ length: len }, (_, i) => (i * 31 + seed * 7) & 0xff);

describe('the v3 VIEW vectors', () => {
  it.each(chunks.map((c) => [c.desc, c] as const))('%s: the records reassemble to the image, acknowledged once', (_d, c) => {
    const a = createViewAssembler();
    const jpeg = fromHex(c.jpeg);
    expect(jpeg).toHaveLength(c.jpeg_len);
    const acks: number[] = [];
    let image: { frame: number; jpeg: Uint8Array } | null = null;
    c.records.forEach((hex, i) => {
      const rec = fromHex(hex);
      expect(rec.length - 8).toBeLessThanOrEqual(c.data_max);
      const r = a.put(rec);
      acks.push(...r.acks);
      if (i < c.records.length - 1) expect(r.image).toBeNull();
      else image = r.image;
    });
    expect(image).not.toBeNull();
    expect(image!.frame).toBe(c.frame);
    expect(Array.from(image!.jpeg)).toEqual(jpeg);
    expect(acks).toEqual([c.frame]);
    expect(a.open()).toBe(0);
    // A replayed record of a finished image is ignored, never acknowledged again.
    expect(a.put(fromHex(c.records[0]!))).toEqual({ image: null, acks: [] });
  });
});

describe('compact pictures (kind 0x02)', () => {
  it.each(compact.map((c) => [c.desc, c] as const))('%s: each picture rebuilt whole (its SHA-256), acknowledged once; the header kept', (_d, c) => {
    const a = createViewAssembler();
    for (const im of c.images) {
      const acks: number[] = [];
      let image: { frame: number; jpeg: Uint8Array } | null = null;
      im.records.forEach((hex, i) => {
        const rec = fromHex(hex);
        expect(rec[0]).toBe(im.kind);
        expect(rec.length - 8).toBeLessThanOrEqual(c.data_max);
        const r = a.put(Uint8Array.from(rec));
        acks.push(...r.acks);
        if (i < im.records.length - 1) expect(r.image).toBeNull();
        else image = r.image;
      });
      expect(image!.frame).toBe(im.frame);
      expect(image!.jpeg).toHaveLength(im.jpeg_len);
      expect(toHexStr(image!.jpeg)).toBe(im.jpeg);
      expect(toHexStr(sha256(image!.jpeg))).toBe(im.sha256);
      // a compact picture carries the body only: its total is the picture less the header
      expect(im.total).toBe(im.kind === 0x02 ? im.jpeg_len - c.hdr_len : im.jpeg_len);
      expect(acks).toEqual([im.frame]);
    }
    expect(c.images.some((im) => im.kind === 0x02)).toBe(true);
    expect(a.headerLength()).toBe(c.hdr_len);
    expect(jpegHeaderLength(fromHex(c.images[0]!.jpeg))).toBe(c.hdr_len);
    expect(a.open()).toBe(0);
  });

  it.each([
    ['SOI, DQT, SOS: past the SOS segment', [0xff, 0xd8, 0xff, 0xdb, 0x00, 0x03, 0x01, 0xff, 0xda, 0x00, 0x03, 0x00, 0x11, 0x22], 12],
    ['no SOS', [0xff, 0xd8, 0xff, 0xdb, 0x00, 0x03, 0x01, 0xff, 0xd9], null],
    ['not a JPEG', [0x00, 0x01, 0x02], null],
    ['a segment running past the end', [0xff, 0xd8, 0xff, 0xdb, 0x00, 0x40, 0x01], null],
  ] as const)('the header’s end: %s', (_d, jpeg, len) => {
    expect(jpegHeaderLength(Uint8Array.from(jpeg))).toBe(len);
  });

  it.each(compact.map((c) => [c.desc, c] as const))('%s: the sealed records (direction 3, k_dp of session_after_pair) open to the records, counters from 0', (_d, c) => {
    const kdp = Uint8Array.from(fromHex(v3.v3.session_after_pair.k_dp));
    c.sealed.forEach((x, i) => {
      expect(x.ctr).toBe(i);
      const opened = openRaw(kdp, DIR_VIEW, fromHex(x.wire));
      expect(opened).not.toBeNull();
      expect(opened!.ctr).toBe(x.ctr);
      expect(toHexStr(opened!.frame)).toBe(x.record);
      expect(opened!.frame[2]).toBe(x.frame);
      expect(toHexStr(sealView(kdp, x.ctr, fromHex(x.record)))).toBe(x.wire);
    });
  });

  /** The first stream's whole picture, header and two compact bodies. */
  const s0 = { header_len: compact[0]!.hdr_len, images: compact[0]!.images };
  const whole = s0.images[0]!.records.map((h) => fromHex(h));
  const compactRecord = (frame: number, body: number[], offset = 0, total = body.length): number[] => [0x02, 0x01, frame, 0x80, total & 0xff, total >> 8, offset & 0xff, offset >> 8, ...body];

  it('start() forgets the header: a compact picture after it is acknowledged and dropped until a whole one comes', () => {
    const a = createViewAssembler();
    for (const r of whole) a.put(r);
    expect(a.headerLength()).toBe(s0.header_len);
    a.wipe();
    // the stream stopping keeps it (only a new stream forgets it)
    expect(a.headerLength()).toBe(s0.header_len);
    a.start();
    expect(a.headerLength()).toBe(0);
    expect(a.put(compactRecord(1, [1, 2, 3, 0xff, 0xd9]))).toEqual({ image: null, acks: [1] });
  });

  it('a compact picture begun under one header and finished after a new whole picture takes the new header', () => {
    const a = createViewAssembler();
    for (const r of whole) a.put(r);
    expect(a.put(compactRecord(2, [9, 9, 9], 0, 6))).toEqual({ image: null, acks: [] });
    // frame 3: a whole picture with another quantisation table
    const other = Array.from(fromHex(s0.images[0]!.jpeg));
    other[7] = other[7]! ^ 0x55;
    const r3 = a.put([0x01, 0x01, 3, 0x80, other.length & 0xff, other.length >> 8, 0, 0, ...other.slice(0, 200)]);
    expect(r3.image).toBeNull();
    const done3 = a.put([0x01, 0x01, 3, 0x80, other.length & 0xff, other.length >> 8, 200, 0, ...other.slice(200)]);
    expect(done3.image?.frame).toBe(3);
    const r2 = a.put(compactRecord(2, [8, 0xff, 0xd9], 3, 6));
    expect(r2.acks).toEqual([2]);
    expect(Array.from(r2.image!.jpeg)).toEqual([...other.slice(0, s0.header_len), 9, 9, 9, 8, 0xff, 0xd9]);
  });

  it('a record of the other kind for an open image gives it up', () => {
    const a = createViewAssembler();
    for (const r of whole) a.put(r);
    a.put(compactRecord(2, [1, 2], 0, 4));
    expect(a.put([0x01, 0x01, 2, 0x80, 4, 0, 2, 0, 3, 4])).toEqual({ image: null, acks: [2] });
    expect(a.open()).toBe(0);
  });

  it('start() and wipe() zero an open compact picture, header bytes included', () => {
    const bufs: Uint8Array[] = [];
    const a = createViewAssembler({ alloc: (n) => (bufs.push(new Uint8Array(n)), bufs[bufs.length - 1]!) });
    for (const r of whole) a.put(r);
    a.put(compactRecord(2, [7, 7, 7], 0, 10));
    const open = bufs[bufs.length - 1]!;
    expect(open.length).toBe(s0.header_len + 10);
    expect(open.some((b) => b !== 0)).toBe(true);
    a.wipe();
    expect(open.every((b) => b === 0)).toBe(true);
  });
});

describe('reassembly rules', () => {
  it('ignores another kind or version, frame 0 and a record shorter than its header', () => {
    const a = createViewAssembler();
    expect(a.put([0x03, 0x01, 1, 0, 4, 0, 0, 0, 1, 2, 3, 4])).toEqual({ image: null, acks: [] });
    expect(a.put([0x00, 0x01, 1, 0, 4, 0, 0, 0, 1, 2, 3, 4])).toEqual({ image: null, acks: [] });
    expect(a.put([0x01, 0x02, 1, 0, 4, 0, 0, 0, 1, 2, 3, 4])).toEqual({ image: null, acks: [] });
    expect(a.put(record(0, 4, 0, [1, 2, 3, 4]))).toEqual({ image: null, acks: [] });
    expect(a.put([0x01, 0x01, 1, 0, 4, 0, 0])).toEqual({ image: null, acks: [] });
    expect(a.open()).toBe(0);
  });

  it('a record off its place, past total, with another total or a total above 6144 gives its image up, acknowledged once', () => {
    const img = bytes(300);
    const recs = cut(5, img, 100);
    const gap = createViewAssembler();
    gap.put(recs[0]!);
    expect(gap.put(recs[2]!)).toEqual({ image: null, acks: [5] });
    expect(gap.put(recs[1]!)).toEqual({ image: null, acks: [] });

    const past = createViewAssembler();
    expect(past.put(record(6, 10, 0, bytes(11)))).toEqual({ image: null, acks: [6] });

    const other = createViewAssembler();
    other.put(record(7, 20, 0, bytes(10)));
    expect(other.put(record(7, 21, 10, bytes(10)))).toEqual({ image: null, acks: [7] });

    const big = createViewAssembler();
    expect(big.put(record(8, VIEW_MAX_JPEG + 1, 0, bytes(10)))).toEqual({ image: null, acks: [8] });
    expect(big.open()).toBe(0);
  });

  it('a duplicate record gives the image up (records come in order)', () => {
    const a = createViewAssembler();
    const recs = cut(3, bytes(200), 100);
    a.put(recs[0]!);
    expect(a.put(recs[0]!)).toEqual({ image: null, acks: [3] });
  });

  it('keeps 4 images open; a fifth gives up the oldest; interleaved images all complete', () => {
    expect(VIEW_SLOTS).toBe(4);
    const a = createViewAssembler();
    const imgs = [1, 2, 3, 4, 5].map((f) => cut(f, bytes(200, f), 100));
    for (const i of imgs.slice(0, 4)) a.put(i[0]!);
    expect(a.open()).toBe(4);
    expect(a.put(imgs[4]![0]!)).toEqual({ image: null, acks: [1] });
    for (const f of [3, 2, 5, 4]) {
      const r = a.put(imgs[f - 1]![1]!);
      expect(r.image?.frame).toBe(f);
      expect(Array.from(r.image!.jpeg)).toEqual(bytes(200, f));
    }
    expect(a.open()).toBe(0);
  });

  it('runs 300 images across the 255 → 1 wrap: every image shows once, each acknowledged once', () => {
    const a = createViewAssembler();
    const seen: number[] = [];
    const acks: number[] = [];
    for (let k = 0; k < 300; k++) {
      const f = (k % 255) + 1;
      for (const rec of cut(f, bytes(150, f), 69)) {
        const r = a.put(rec);
        acks.push(...r.acks);
        if (r.image) seen.push(r.image.frame);
      }
    }
    expect(seen).toHaveLength(300);
    expect(acks).toEqual(seen);
    expect(seen[255]).toBe(1);
  });

  it('start() forgets the finished frames, so a new stream’s frame 1 shows; without it, it is ignored', () => {
    const a = createViewAssembler();
    for (const rec of cut(1, bytes(100), 50)) a.put(rec);
    const again = cut(1, bytes(100, 9), 50);
    expect(a.put(again[0]!)).toEqual({ image: null, acks: [] });
    a.start();
    a.put(again[0]!);
    const r = a.put(again[1]!);
    expect(r.image?.frame).toBe(1);
    expect(Array.from(r.image!.jpeg)).toEqual(bytes(100, 9));
  });

  it('start() and wipe() zero the open images and drop them unacknowledged', () => {
    const filled: Uint8Array[] = [];
    const a = createViewAssembler({
      alloc: (n) => {
        const b = new Uint8Array(n);
        filled.push(b);
        return b;
      },
    });
    a.put(record(4, 10, 0, [9, 9, 9, 9, 9]));
    expect(filled[0]!.slice(0, 5)).toEqual(new Uint8Array([9, 9, 9, 9, 9]));
    a.wipe();
    expect(Array.from(filled[0]!)).toEqual(new Array(10).fill(0));
    expect(a.open()).toBe(0);
    // The rest of a wiped image starts nothing: it is off its place.
    expect(a.put(record(4, 10, 5, [1, 1, 1, 1, 1]))).toEqual({ image: null, acks: [4] });
  });
});

describe('the data URI', () => {
  it('is standard base64 with padding', () => {
    for (const len of [0, 1, 2, 3, 4, 5, 255, 3000]) {
      const b = bytes(len);
      expect(toBase64(b)).toBe(btoa(String.fromCharCode(...b)));
    }
    expect(jpegDataUri([0xff, 0xd8, 0xff, 0xd9])).toBe('data:image/jpeg;base64,/9j/2Q==');
  });
});

describe('the orientation byte (the header\'s byte 3)', () => {
  test('bit 7 known, bits 0-1 k; 0 (older firmware) unknown', () => {
    expect(viewOrient(0)).toBeNull();
    expect(viewOrient(0x03)).toBeNull();
    expect([0x80, 0x81, 0x82, 0x83].map(viewOrient)).toEqual([0, 1, 2, 3]);
    expect(viewOrient(0xfd)).toBe(1);
  });

  test.each([
    [0, null],
    [0x80, 0],
    [0x83, 3],
  ] as const)('byte %i: the image carries orientation %s', (byte, k) => {
    const a = createViewAssembler();
    const jpeg = bytes(500, 3);
    const recs = cut(9, jpeg, 216).map((r) => {
      r[3] = byte;
      return r;
    });
    let got: { frame: number; jpeg: Uint8Array; orient: number | null } | null = null;
    for (const r of recs) got = a.put(r).image ?? got;
    expect(got).not.toBeNull();
    expect(got!.orient).toBe(k);
    expect(Array.from(got!.jpeg)).toEqual(jpeg);
  });
});

describe('the URI\'s base64', () => {
  test('the native btoa path and the JavaScript one agree for every length', () => {
    for (let n = 0; n < 70; n++) {
      const b = Uint8Array.from(bytes(n, n));
      expect(fastBase64(b, btoa)).toBe(toBase64(b));
      expect(fastBase64(b, null)).toBe(toBase64(b));
    }
    const big = Uint8Array.from(bytes(VIEW_MAX_JPEG, 5));
    expect(fastBase64(big, btoa)).toBe(toBase64(big));
    expect(jpegDataUri(big)).toBe(`data:image/jpeg;base64,${toBase64(big)}`);
  });
});
