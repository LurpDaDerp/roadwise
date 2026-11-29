/**
 * Reads a PNG into 8-bit RGBA pixels, in JavaScript (`fflate` inflates the image data): the share
 * card's capture (`react-native-view-shot`). Truecolour only, the two forms a capture comes in:
 * RGB or RGBA (colour types 2 and 6), 8 or 16 bits a sample (16 keeps each sample's high byte), not
 * interlaced. Anything else throws, and the caller shares the PNG as it is.
 *
 * A capture tagged Display P3 (an `iCCP` profile named for it, or a `cICP` chunk with P3
 * primaries, which a wide-colour iPhone can write) is converted to sRGB (`displayP3ToSrgb`), the
 * colours a GIF is read in.
 */
import { unzlibSync } from 'fflate';

/** Straight (not premultiplied) 8-bit RGBA, row by row from the top left. */
export type RgbaImage = { width: number; height: number; data: Uint8Array };

export type DecodedPng = RgbaImage & {
  /** The image's colours are Display P3 (its `iCCP` or `cICP` chunk says so). */
  p3: boolean;
};

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const u32 = (b: Uint8Array, o: number) => ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
const tag = (b: Uint8Array, o: number) => String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!);

/** `cICP` colour primaries code for Display P3 (ITU-T H.273: SMPTE EG 432-1). */
const CICP_P3 = 12;

export function decodePng(bytes: Uint8Array): DecodedPng {
  for (let i = 0; i < SIGNATURE.length; i++) if (bytes[i] !== SIGNATURE[i]) throw new Error('not a PNG');
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = -1;
  let p3 = false;
  const idat: Uint8Array[] = [];
  let idatLength = 0;
  let o = 8;
  while (o + 8 <= bytes.length) {
    const length = u32(bytes, o);
    const type = tag(bytes, o + 4);
    const start = o + 8;
    if (start + length > bytes.length) throw new Error('PNG cut short');
    if (type === 'IHDR') {
      width = u32(bytes, start);
      height = u32(bytes, start + 4);
      depth = bytes[start + 8]!;
      colorType = bytes[start + 9]!;
      if (bytes[start + 12] !== 0) throw new Error('interlaced PNG');
    } else if (type === 'iCCP') {
      let name = '';
      for (let i = start; i < start + Math.min(length, 80) && bytes[i] !== 0; i++) name += String.fromCharCode(bytes[i]!);
      if (/p3/i.test(name)) p3 = true;
    } else if (type === 'cICP') {
      if (bytes[start] === CICP_P3) p3 = true;
    } else if (type === 'IDAT') {
      idat.push(bytes.subarray(start, start + length));
      idatLength += length;
    } else if (type === 'IEND') {
      break;
    }
    o = start + length + 4;
  }
  if (width <= 0 || height <= 0) throw new Error('PNG has no header');
  if (depth !== 8 && depth !== 16) throw new Error(`PNG bit depth ${depth}`);
  if (colorType !== 2 && colorType !== 6) throw new Error(`PNG colour type ${colorType}`);
  if (idat.length === 0) throw new Error('PNG has no image data');

  const packed = new Uint8Array(idatLength);
  let at = 0;
  for (const part of idat) {
    packed.set(part, at);
    at += part.length;
  }
  const raw = unzlibSync(packed);

  const channels = colorType === 6 ? 4 : 3;
  const sample = depth / 8;
  const bpp = channels * sample;
  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) throw new Error('PNG image data cut short');
  unfilter(raw, height, stride, bpp);

  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    let src = y * (stride + 1) + 1;
    let dst = y * width * 4;
    for (let x = 0; x < width; x++) {
      // The high byte of a 16-bit sample comes first (network order).
      data[dst] = raw[src]!;
      data[dst + 1] = raw[src + sample]!;
      data[dst + 2] = raw[src + 2 * sample]!;
      data[dst + 3] = channels === 4 ? raw[src + 3 * sample]! : 255;
      src += bpp;
      dst += 4;
    }
  }
  return { width, height, data, p3 };
}

/**
 * Undoes each row's filter in place (PNG's five: none, sub, up, average, Paeth). `raw` holds the
 * rows, each led by its filter byte; `bpp` is the bytes a pixel takes (at least 1).
 */
function unfilter(raw: Uint8Array, height: number, stride: number, bpp: number): void {
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    const filter = raw[row]!;
    const p = row + 1;
    const up = p - stride - 1; // the row above's first byte (only read when y > 0)
    const hasUp = y > 0;
    switch (filter) {
      case 0:
        break;
      case 1:
        for (let i = bpp; i < stride; i++) raw[p + i] = (raw[p + i]! + raw[p + i - bpp]!) & 255;
        break;
      case 2:
        if (hasUp) for (let i = 0; i < stride; i++) raw[p + i] = (raw[p + i]! + raw[up + i]!) & 255;
        break;
      case 3:
        for (let i = 0; i < stride; i++) {
          const a = i >= bpp ? raw[p + i - bpp]! : 0;
          const b = hasUp ? raw[up + i]! : 0;
          raw[p + i] = (raw[p + i]! + ((a + b) >> 1)) & 255;
        }
        break;
      case 4:
        for (let i = 0; i < stride; i++) {
          const a = i >= bpp ? raw[p + i - bpp]! : 0;
          const b = hasUp ? raw[up + i]! : 0;
          const c = hasUp && i >= bpp ? raw[up + i - bpp]! : 0;
          const pa = Math.abs(b - c);
          const pb = Math.abs(a - c);
          const pc = Math.abs(a + b - 2 * c);
          const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          raw[p + i] = (raw[p + i]! + pred) & 255;
        }
        break;
      default:
        throw new Error(`PNG filter ${filter}`);
    }
  }
}

/** Display P3 (linear) to sRGB (linear), both D65. */
const P3_TO_SRGB = [1.2249401, -0.2249404, 0, -0.0420569, 1.0420571, 0, -0.0196376, -0.0786361, 1.0982735] as const;

let toLinear: Float32Array | null = null;
let toSrgb: Uint8Array | null = null;
/** Steps in the linear-to-sRGB table: fine enough that every 8-bit output level is reachable. */
const SRGB_STEPS = 4096;

function tables(): { lin: Float32Array; enc: Uint8Array } {
  if (!toLinear || !toSrgb) {
    toLinear = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const c = i / 255;
      toLinear[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }
    toSrgb = new Uint8Array(SRGB_STEPS + 1);
    for (let i = 0; i <= SRGB_STEPS; i++) {
      const l = i / SRGB_STEPS;
      const c = l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055;
      toSrgb[i] = Math.round(c * 255);
    }
  }
  return { lin: toLinear, enc: toSrgb };
}

/**
 * Converts Display P3 pixels to sRGB in place (both use the sRGB tone curve): colours outside sRGB
 * are clipped. Alpha is untouched. Each distinct colour is worked out once.
 */
export function displayP3ToSrgb(img: RgbaImage): void {
  const { lin, enc } = tables();
  const m = P3_TO_SRGB;
  const seen = new Map<number, number>();
  const d = img.data;
  const clip = (v: number) => enc[Math.round(Math.min(1, Math.max(0, v)) * SRGB_STEPS)]!;
  for (let i = 0; i < d.length; i += 4) {
    const key = (d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!;
    let out = seen.get(key);
    if (out === undefined) {
      const r = lin[d[i]!]!;
      const g = lin[d[i + 1]!]!;
      const b = lin[d[i + 2]!]!;
      out = (clip(m[0] * r + m[1] * g + m[2] * b) << 16) | (clip(m[3] * r + m[4] * g + m[5] * b) << 8) | clip(m[6] * r + m[7] * g + m[8] * b);
      seen.set(key, out);
    }
    d[i] = (out >> 16) & 255;
    d[i + 1] = (out >> 8) & 255;
    d[i + 2] = out & 255;
  }
}
