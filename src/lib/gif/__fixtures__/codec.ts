/**
 * Test helpers: a small PNG writer (any filter per row, 8 or 16 bits, RGB or RGBA, an optional
 * colour profile name) and a GIF reader that hands back each frame's indices and control block.
 */
import { zlibSync } from 'fflate';

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * A PNG of `samples` (each pixel's channels, each sample 0..255 for 8 bits or 0..65535 for 16),
 * row `y` filtered with `filters[y % filters.length]`, its image data split over two IDAT chunks.
 */
export function makePng(
  width: number,
  height: number,
  samples: ArrayLike<number>,
  { depth = 8, alpha = true, filters = [0, 1, 2, 3, 4], profile }: { depth?: 8 | 16; alpha?: boolean; filters?: number[]; profile?: string } = {}
): Uint8Array {
  const channels = alpha ? 4 : 3;
  const bpp = (channels * depth) / 8;
  const stride = width * bpp;
  const rows: Uint8Array[] = [];
  const plain = new Uint8Array(stride * height);
  for (let i = 0; i < width * height * channels; i++) {
    const s = samples[i]!;
    if (depth === 16) {
      plain[i * 2] = s >> 8;
      plain[i * 2 + 1] = s & 255;
    } else plain[i] = s;
  }
  for (let y = 0; y < height; y++) {
    const f = filters[y % filters.length]!;
    const row = new Uint8Array(stride + 1);
    row[0] = f;
    for (let i = 0; i < stride; i++) {
      const x = plain[y * stride + i]!;
      const a = i >= bpp ? plain[y * stride + i - bpp]! : 0;
      const b = y > 0 ? plain[(y - 1) * stride + i]! : 0;
      const c = y > 0 && i >= bpp ? plain[(y - 1) * stride + i - bpp]! : 0;
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, c);
      row[i + 1] = (x - pred) & 255;
    }
    rows.push(row);
  }
  const z = zlibSync(concat(rows));
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = depth;
  ihdr[9] = alpha ? 6 : 2;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr)];
  if (profile) parts.push(chunk('iCCP', concat([new TextEncoder().encode(profile), new Uint8Array([0, 0, 120, 156, 3, 0, 0, 0, 0, 1])])));
  const half = Math.floor(z.length / 2);
  parts.push(chunk('IDAT', z.subarray(0, half)), chunk('IDAT', z.subarray(half)), chunk('IEND', new Uint8Array(0)));
  return concat(parts);
}

export type GifFrame = { indices: Uint8Array; delay: number; dispose: number; transparent: number | null; left: number; top: number; width: number; height: number };
export type Gif = { header: string; width: number; height: number; palette: number[][]; loops: number | null; frames: GifFrame[] };

function lzwDecode(minCode: number, data: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  const clear = 1 << minCode;
  const end = clear + 1;
  let codeSize = minCode + 1;
  let dict: number[][] = [];
  const reset = () => {
    dict = [];
    for (let i = 0; i < clear; i++) dict[i] = [i];
    dict[clear] = [];
    dict[end] = [];
    codeSize = minCode + 1;
  };
  reset();
  let bits = 0;
  let acc = 0;
  let o = 0;
  let prev: number[] | null = null;
  for (let p = 0; p < data.length; p++) {
    acc |= data[p]! << bits;
    bits += 8;
    while (bits >= codeSize) {
      const code = acc & ((1 << codeSize) - 1);
      acc >>>= codeSize;
      bits -= codeSize;
      if (code === clear) {
        reset();
        prev = null;
        continue;
      }
      if (code === end) return out;
      let entry: number[];
      if (code < dict.length) entry = dict[code]!;
      else if (prev) entry = [...prev, prev[0]!];
      else throw new Error('bad LZW');
      for (const v of entry) out[o++] = v;
      if (prev) {
        dict.push([...prev, entry[0]!]);
        if (dict.length === 1 << codeSize && codeSize < 12) codeSize++;
      }
      prev = entry;
    }
  }
  return out;
}

export function readGif(b: Uint8Array): Gif {
  const header = String.fromCharCode(...b.subarray(0, 6));
  const width = b[6]! | (b[7]! << 8);
  const height = b[8]! | (b[9]! << 8);
  const flags = b[10]!;
  let o = 13;
  const palette: number[][] = [];
  if (flags & 0x80) {
    const n = 2 << (flags & 7);
    for (let i = 0; i < n; i++) palette.push([b[o + i * 3]!, b[o + i * 3 + 1]!, b[o + i * 3 + 2]!]);
    o += n * 3;
  }
  let loops: number | null = null;
  const frames: GifFrame[] = [];
  let gce = { delay: 0, dispose: 0, transparent: null as number | null };
  const blocks = () => {
    const parts: Uint8Array[] = [];
    while (b[o] !== 0) {
      const n = b[o]!;
      parts.push(b.subarray(o + 1, o + 1 + n));
      o += n + 1;
    }
    o += 1;
    return concat(parts);
  };
  while (o < b.length) {
    const t = b[o++]!;
    if (t === 0x3b) break;
    if (t === 0x21) {
      const label = b[o++]!;
      const data = blocks();
      if (label === 0xf9) gce = { delay: (data[1]! | (data[2]! << 8)) * 10, dispose: (data[0]! >> 2) & 7, transparent: data[0]! & 1 ? data[3]! : null };
      else if (label === 0xff && data.length >= 14) loops = data[12]! | (data[13]! << 8);
    } else if (t === 0x2c) {
      const left = b[o]! | (b[o + 1]! << 8);
      const top = b[o + 2]! | (b[o + 3]! << 8);
      const w = b[o + 4]! | (b[o + 5]! << 8);
      const h = b[o + 6]! | (b[o + 7]! << 8);
      const f = b[o + 8]!;
      o += 9;
      if (f & 0x80) o += (2 << (f & 7)) * 3;
      const min = b[o++]!;
      frames.push({ indices: lzwDecode(min, blocks(), w * h), ...gce, left, top, width: w, height: h });
    } else throw new Error(`bad block ${t}`);
  }
  return { header, width, height, palette, loops, frames };
}

/** Each frame drawn over the last (disposal 1), as palette indices; transparent pixels keep what was there (255 to begin). */
export function composite(gif: Gif): Uint8Array[] {
  const screen = new Uint8Array(gif.width * gif.height).fill(255);
  return gif.frames.map((f) => {
    for (let i = 0; i < f.indices.length; i++) if (f.indices[i] !== f.transparent) screen[i] = f.indices[i]!;
    return screen.slice();
  });
}
