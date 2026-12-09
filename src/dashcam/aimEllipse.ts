// The oval on the aiming picture: the face range, "keep your whole face inside this". DashPal's face
// model finds a face anywhere in the picture as long as no part of it is cut off at the edges, so
// the oval is not a target in the middle: it fills most of the picture (88 % of its width, 92 % of
// its height) and only the margin along the edges, where a face starts to be cut off, lies outside
// it. It is drawn on the picture as it arrives over BLE and scales with the picture, never with the
// screen. Inside it the picture is left exactly as it is; outside, a black shade at
// `AIM_SHADE_OPACITY` keeps the rest visible but darker. The aim ring sits on its edge, just
// outside, so it never covers the inside either. Pure: no React, no storage.

/**
 * The four numbers, all that the oval is: its centre (x as a fraction of the picture's width, y of
 * its height) and its half-axes, `a` as a fraction of the picture's WIDTH and `b` of its HEIGHT, so
 * it fits the picture in any shape: a circle-like oval in the square picture (192 x 192), and inside
 * the older 192 x 144 and 144 x 192 pictures too. Centred, so the phone's mirror and the picture's
 * quarter-turns leave it where it is.
 */
export const AIM_ELLIPSE = { cx: 0.5, cy: 0.5, a: 0.44, b: 0.46 } as const;

/** The black shade outside the oval (45-55 % asked for). */
export const AIM_SHADE_OPACITY = 0.5;

/** The picture's shape before the first image says otherwise: DashPal's square 192 x 192. */
export const AIM_DEFAULT_SIZE = { width: 192, height: 192 } as const;

export interface AimOval {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

/** The oval in a picture (or a view showing it whole) `width` x `height`, in the same units. */
export function aimOval(width: number, height: number): AimOval {
  return { cx: AIM_ELLIPSE.cx * width, cy: AIM_ELLIPSE.cy * height, rx: AIM_ELLIPSE.a * width, ry: AIM_ELLIPSE.b * height };
}

/** The point (x, y) is inside the oval or on its edge. */
export function insideAimOval(x: number, y: number, width: number, height: number): boolean {
  const o = aimOval(width, height);
  const dx = (x - o.cx) / o.rx;
  const dy = (y - o.cy) / o.ry;
  return dx * dx + dy * dy <= 1;
}

const n = (v: number): string => String(Math.round(v * 1000) / 1000);

/**
 * The shade's path: the whole picture, then the oval (two half arcs) as a hole, for
 * `fillRule="evenodd"`. Filled black at `AIM_SHADE_OPACITY`, it darkens only what lies outside.
 */
export function aimShadePath(width: number, height: number): string {
  const { cx, cy, rx, ry } = aimOval(width, height);
  const rect = `M0 0H${n(width)}V${n(height)}H0Z`;
  const oval = `M${n(cx - rx)} ${n(cy)}A${n(rx)} ${n(ry)} 0 1 0 ${n(cx + rx)} ${n(cy)}A${n(rx)} ${n(ry)} 0 1 0 ${n(cx - rx)} ${n(cy)}Z`;
  return `${rect}${oval}`;
}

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
