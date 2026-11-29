/**
 * A stand-in for a captured share card, `width` × `height` px: the tier's gradient ground with its
 * ridge (as `<ShareCard shine="none">` draws them), rounded corners, a white wordmark and facts as
 * blocks, a gold score block and a gold route line. RGBA, straight alpha.
 */
import type { MeritTier } from '@scoring';

import { meritCardStops } from '@/features/drives/merit';
import { CARD_SIZE, MERIT_REVEAL, RIDGE_BAND, RIDGE_LOCATIONS, RIDGE_PARK, RIDGE_PROFILE, SHINE_LAYERS, shineAlphaAt } from '@/features/drives/meritReveal';
import { parseColor } from '@/ui/sky/color';

const rgb = (c: string) => {
  const p = parseColor(c);
  return [p.r, p.g, p.b] as const;
};

export function syntheticCard(tier: MeritTier, width = 480, height = 600): Uint8Array {
  const [a, b] = meritCardStops(tier).map(rgb) as unknown as [readonly number[], readonly number[]];
  const ridge = MERIT_REVEAL[tier].shine.ridge;
  const rc = ridge ? rgb(ridge.color) : null;
  const s = width / CARD_SIZE.width;
  const radius = 28 * s;
  const px = new Uint8Array(width * height * 4);
  const inBox = (x: number, y: number, l: number, t: number, r: number, bt: number) => x >= l * s && x < r * s && y >= t * s && y < bt * s;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const u = (x + 0.5) / width;
      const v = (y + 0.5) / height;
      const t = Math.min(1, Math.max(0, ((u - 0.1) * 0.8 + v) / (0.8 * 0.8 + 1)));
      const ra = ridge
        ? shineAlphaAt(x + 0.5, y + 0.5, { height, centreX: RIDGE_PARK * width, bandWidth: RIDGE_BAND * width, core: ridge.alpha, angle: SHINE_LAYERS.streaks.angle, locations: RIDGE_LOCATIONS, profile: RIDGE_PROFILE })
        : 0;
      let c = [0, 1, 2].map((k) => {
        const g = a[k]! + (b[k]! - a[k]!) * t;
        return Math.round(rc ? g + (rc[k]! - g) * ra : g);
      });
      // wordmark, facts labels (white), score (gold), route (gold diagonal)
      if (inBox(x, y, 20, 20, 116, 44) && (x >> 2) % 3 !== 0) c = [255, 255, 255];
      if (inBox(x, y, 20, 300, 300, 330) && (x >> 3) % 4 !== 0) c = [255, 195, 0];
      if (inBox(x, y, 20, 350, 300, 380) && (x >> 2) % 5 !== 0) c = [240, 240, 240];
      const rx = x / s;
      const ry = y / s;
      if (rx > 70 && rx < 250 && ry > 90 && ry < 240 && Math.abs(ry - 90 - (rx - 70) * (150 / 180)) < 3) c = [255, 195, 0];
      // rounded corners
      const cx = Math.min(Math.max(x + 0.5, radius), width - radius);
      const cy = Math.min(Math.max(y + 0.5, radius), height - radius);
      const out = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) > radius;
      px[i] = c[0]!;
      px[i + 1] = c[1]!;
      px[i + 2] = c[2]!;
      px[i + 3] = out ? 0 : 255;
    }
  }
  return px;
}
