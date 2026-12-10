// What the phone reads from an aiming picture's JPEG markers, never the picture itself: its size
// (the screen's box takes the picture's shape) and, for the compact pictures (`view.ts`), where its
// header ends. Pure: no React, no storage.

/**
 * A JPEG's size from its frame header (SOF0-SOF15 but DHT, JPG and DAC), or null when none is found
 * in its first bytes. Reads only the markers' lengths, never the picture.
 */
export function jpegSize(jpeg: ArrayLike<number>): { width: number; height: number } | null {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < jpeg.length) {
    if (jpeg[i] !== 0xff) return null;
    const marker = jpeg[i + 1]!;
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const len = (jpeg[i + 2]! << 8) | jpeg[i + 3]!;
    if (len < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = (jpeg[i + 5]! << 8) | jpeg[i + 6]!;
      const width = (jpeg[i + 7]! << 8) | jpeg[i + 8]!;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += 2 + len;
  }
  return null;
}

/** The longest header a compact aiming picture reuses (docs/BLE_PROTOCOL.md §3.4). */
export const JPEG_HEADER_MAX = 1024;

/**
 * Where a JPEG's header ends: the offset just past its start-of-scan segment, read as the dashcam
 * does (from FF D8 through segments `FF xx len_hi len_lo`, up to and including FF DA, whose length
 * gives its end). Null when the markers do not lead to FF DA within the first `JPEG_HEADER_MAX`
 * bytes.
 */
export function jpegHeaderLength(jpeg: ArrayLike<number>): number | null {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= jpeg.length && i < JPEG_HEADER_MAX) {
    if (jpeg[i] !== 0xff) return null;
    const marker = jpeg[i + 1]!;
    const len = (jpeg[i + 2]! << 8) | jpeg[i + 3]!;
    if (len < 2 || marker === 0xd8 || marker === 0xd9 || marker === 0xff) return null;
    const end = i + 2 + len;
    if (marker === 0xda) return end <= JPEG_HEADER_MAX && end <= jpeg.length ? end : null;
    i = end;
  }
  return null;
}
