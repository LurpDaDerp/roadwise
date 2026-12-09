// The driving screen's layout (drive-screen design §3, §5.12): worked phones, End always inside the
// window, nothing overlapping, the numerals large enough.
import { compassGeometry, DIGIT_ADVANCE_EM, DIGIT_HEIGHT_EM, haloGeometry, numeralLineHeight, signMetrics, SPEED_UNIT_GAP_PT, unitLineHeight, unitTop } from '@/ui/drive';
import { numeralBoxWidth, numeralWidthEm } from '@/ui/drive/SpeedReadout';

import {
  HUD_COMPACT_BAND_MIN_PT,
  HUD_COMPACT_NAV_H_PT,
  HUD_NAV_H_PT,
  HUD_NAV_W_PT,
  HUD_NOT_DRIVING_PT,
  HUD_SOS_HALO_CLEAR_PT,
  HUD_SOS_PT,
  HUD_WEATHER_MIN_HALO_PT,
  HUD_WEATHER_PT,
  hudLayout,
  snapRect,
  type HudLayout,
  type HudLayoutInput,
  type Rect,
} from '../hudLayout';
import { SOS_CALL_H_PT } from '../EmergencyPanel';

const ZERO = { top: 0, bottom: 0, left: 0, right: 0 };
const L = (o: Partial<HudLayoutInput> & { width: number; height: number }): HudLayout => hudLayout({ insets: ZERO, fontScale: 1, chip: false, units: 'mi', ...o });

const inside = (r: Rect, w: number, h: number) => r.x >= -1e-9 && r.y >= -1e-9 && r.x + r.w <= w + 1e-9 && r.y + r.h <= h + 1e-9;
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w - 1e-9 && b.x < a.x + a.w - 1e-9 && a.y < b.y + b.h - 1e-9 && b.y < a.y + a.h - 1e-9;
/** `r` grown by `d` on every side (a touch box with its slop). */
const grow = (r: Rect, d: number): Rect => ({ x: r.x - d, y: r.y - d, w: r.w + 2 * d, h: r.h + 2 * d });
/** A rect meets the halo's compass (its outer edge, around the lit ring). */
/** How far the emergency button's round face is from the compass's outer edge. */
function faceClearance(sos: Rect, halo: Rect): number {
  const d = Math.hypot(sos.x + sos.w / 2 - (halo.x + halo.w / 2), sos.y + sos.h / 2 - (halo.y + halo.h / 2));
  return d - sos.w / 2 - compassGeometry(halo.w).outer;
}

function hitsCircle(r: Rect, halo: Rect): boolean {
  const cx = halo.x + halo.w / 2;
  const cy = halo.y + halo.h / 2;
  const nx = Math.max(r.x, Math.min(cx, r.x + r.w));
  const ny = Math.max(r.y, Math.min(cy, r.y + r.h));
  return (nx - cx) ** 2 + (ny - cy) ** 2 < compassGeometry(halo.w).outer ** 2 - 1e-6;
}

describe('worked phones (§3.1, §3.2)', () => {
  test('iPhone SE 375 × 667 (status bar 20): halo 295 resting on the "Not driving?" row above End, a 112 pt top row, the R2-1 at 90 × 112', () => {
    const l = L({ width: 375, height: 667, insets: { ...ZERO, top: 20 } });
    expect(l).toMatchObject({ orientation: 'portrait', compact: false });
    expect(l.halo.w).toBe(295);
    expect(l.notDriving).toEqual({ x: 16, y: 519, w: 343, h: HUD_NOT_DRIVING_PT });
    // the halo as low as the row lets it (its box rounded down to whole points)
    expect(519 - (l.halo.y + l.halo.h)).toBeGreaterThanOrEqual(0);
    expect(519 - (l.halo.y + l.halo.h)).toBeLessThan(2);
    expect(l.row).toMatchObject({ y: 32, h: 112 });
    expect([l.sign.w, l.sign.h]).toEqual([90, 112]);
    expect(l.numeralPt2).toBe(135);
  });

  test('top to bottom: the top row (sign left, navigation right), the band, the halo, the weather slot, End across the foot', () => {
    const l = L({ width: 393, height: 852, insets: { ...ZERO, top: 59, bottom: 34 } });
    expect(l.sign.x).toBe(l.row.x);
    expect(l.nav.x + l.nav.w).toBe(l.row.x + l.row.w);
    expect(l.band.y).toBeGreaterThanOrEqual(l.row.y + l.row.h);
    // the halo as near the centre as the shortest top row allows (its compass clears the band by 12 pt)
    expect(l.halo.y + l.halo.h / 2).toBe(430.5);
    expect(hitsCircle(l.band, l.halo)).toBe(false);
    expect(l.halo.y + l.halo.h / 2 - compassGeometry(l.halo.w).outer - (l.band.y + l.band.h)).toBe(12);
    expect(l.row.h).toBe(112);
    expect(l.end).toEqual({ x: 16, y: 852 - 34 - 16 - 76, w: 361, h: 76 });
    expect(l.end.y).toBeGreaterThanOrEqual(l.halo.y + l.halo.h);
    // the link's 44 pt row a gap above End, under the halo
    expect(l.notDriving).toEqual({ x: 16, y: l.end.y - 12 - 44, w: 361, h: 44 });
    // the weather card's 48 pt slot 10 pt above the link's row, across the frame; the halo a gap above it
    expect(l.weather).toEqual({ x: 16, y: l.end.y - 12 - 44 - 10 - HUD_WEATHER_PT, w: 361, h: HUD_WEATHER_PT });
    expect(l.halo.y + l.halo.h).toBeLessThanOrEqual(l.end.y - 12 - 44 - 10 - HUD_WEATHER_PT - 12);
  });

  test('the weather slot only where the halo keeps 336 pt with it (19 pt compass letters): a small phone, landscape and a compact window put the card in the band line', () => {
    expect(L({ width: 375, height: 667, insets: { ...ZERO, top: 20 } }).weather).toBe('line');
    expect(L({ width: 360, height: 640, insets: { ...ZERO, top: 24, bottom: 48 } }).weather).toBe('line');
    expect(L({ width: 667, height: 375 }).weather).toBe('line');
    expect(L({ width: 400, height: 300 }).weather).toBe('line');
    expect(L({ width: 375, height: 812, insets: { ...ZERO, top: 50, bottom: 34 } }).weather).toBe('line');
    for (const [width, height, top] of [
      [393, 852, 59],
      [402, 874, 62],
      [390, 844, 47],
      [430, 932, 59],
    ] as const) {
      const l = L({ width, height, insets: { ...ZERO, top, bottom: 34 } });
      expect(l.weather).not.toBe('line');
      expect(l.halo.w).toBeGreaterThanOrEqual(HUD_WEATHER_MIN_HALO_PT);
    }
    // every box from 336 pt up keeps 19 pt letters
    for (let B = HUD_WEATHER_MIN_HALO_PT; B <= 420; B += 1) expect(compassGeometry(B).letterPt).toBeGreaterThanOrEqual(19);
  });

  test('360 × 640 Android (24 / 48): the link’s row would cost the ring, so it goes in the band line and the halo keeps 260; a 112 pt top row', () => {
    const l = L({ width: 360, height: 640, insets: { ...ZERO, top: 24, bottom: 48 } });
    expect(l.halo.w).toBe(260);
    expect(l.notDriving).toBe('line');
    expect(l.row.h).toBe(112);
    expect(l.numeralPt2).toBe(118);
  });

  test('iPhone 13 mini, 15 and 15 Pro Max: halos 343, 337 and 398 (the 15 and the Pro Max with the weather slot under it)', () => {
    expect(L({ width: 375, height: 812, insets: { ...ZERO, top: 50, bottom: 34 } }).halo.w).toBe(343);
    expect(L({ width: 393, height: 852, insets: { ...ZERO, top: 59, bottom: 34 } }).halo.w).toBe(337);
    const max = L({ width: 430, height: 932, insets: { ...ZERO, top: 59, bottom: 34 } });
    expect(max.halo.w).toBe(398);
    // the row takes what the halo, centred, leaves above the band (its compass clear of it)
    expect(max.row.h).toBe(117);
    expect(max.numeralPt2).toBe(168);
  });

  test('a narrow window (280 wide): the side slots are a third of the row (on whole points); the navigation circle still fits', () => {
    const l = L({ width: 280, height: 600 });
    expect(l.end.w).toBe(248);
    // 248 / 3 = 82.67 from the row's right edge (264): its left edge snaps to 181
    expect(l.nav).toMatchObject({ x: 181, w: 83 });
    expect(l.nav.x + l.nav.w).toBe(l.row.x + l.row.w);
    expect(l.sign.w).toBeLessThanOrEqual(248 / 3);
  });

  test('320 × 568: halo 240 with the link in the band line, a 112 pt top row and the R2-1 at 90 × 112', () => {
    const l = L({ width: 320, height: 568, insets: { ...ZERO, top: 20 } });
    expect(l.halo.w).toBe(240);
    expect(l.notDriving).toBe('line');
    expect(l.row.h).toBe(112);
    expect([l.sign.w, l.sign.h]).toEqual([90, 112]);
  });

  test('km: the round sign at most 116 pt, fitted to its row', () => {
    const l = L({ width: 375, height: 667, units: 'km' });
    expect([l.sign.w, l.sign.h]).toEqual([112, 112]);
    const big = L({ width: 430, height: 932, units: 'km' });
    expect([big.sign.w, big.sign.h]).toEqual([116, 116]);
    const small = L({ width: 320, height: 568, units: 'km' });
    expect([small.sign.w, small.sign.h]).toEqual([96, 96]);
  });

  test('iPhone SE landscape 667 × 375: the sign left of a full-height halo (347), the link and the navigation button right with End under them', () => {
    const l = L({ width: 667, height: 375 });
    expect(l).toMatchObject({ orientation: 'landscape', compact: false });
    expect(l.halo).toMatchObject({ x: 128, y: 12, w: 347, h: 347, ring: true });
    const mid = l.halo.y + l.halo.h / 2;
    // the sign in the left column, level with the halo's centre (185.5: its top snaps from 125.5 to 126)
    expect(mid).toBe(185.5);
    expect(l.sign).toEqual({ x: 16, y: 126, w: 96, h: 120 });
    // the right column, top to bottom: the band, the navigation button, End (160 wide)
    expect(l.band).toEqual({ x: 491, y: 12, w: 160, h: 56 });
    expect(l.nav).toEqual({ x: 523, y: 167, w: 96, h: 104 });
    expect(l.end).toEqual({ x: 491, y: 375 - 16 - 76, w: 160, h: 76 });
    expect(l.end.y).toBe(l.nav.y + l.nav.h + 12);
    // the link's row directly above the navigation button, under the band
    expect(l.notDriving).toEqual({ x: 491, y: 111, w: 160, h: 44 });
    expect([l.numeralPt2, l.numeralPt3]).toEqual([160, 117]);
    // the emergency button a gap under the sign, centred on it
    expect(l.sos).toEqual({ x: 32, y: 258, w: 64, h: 64 });
    // the navigation list covers the halo right of the emergency button, never the buttons or End
    expect(l.panel).toEqual({ x: 104, y: 12, w: 371, h: 347 });
  });

  test('iPhone 15 landscape 852 × 393 (side insets 59, bottom 21): the halo the full height, 344 pt, centred on the screen', () => {
    const l = L({ width: 852, height: 393, insets: { top: 0, bottom: 21, left: 59, right: 59 } });
    expect(l).toMatchObject({ orientation: 'landscape', compact: false, halo: { y: 12, w: 344, ring: true }, notDriving: { x: 614, w: 163, h: 44 } });
    expect(l.halo.x + l.halo.w / 2).toBe(852 / 2);
    expect(l.end).toMatchObject({ x: 852 - 75 - 163, w: 163 });
    expect(l.sign.x).toBeGreaterThanOrEqual(75);
    expect(l.nav.x + l.nav.w).toBeLessThanOrEqual(852 - 75);
  });

  test('a wide landscape window (an iPad, 1194 × 834): the 420 pt halo centred on the screen, End at most 420 wide', () => {
    const l = L({ width: 1194, height: 834 });
    expect(l.halo).toMatchObject({ w: 420, ring: true });
    expect(l.halo.x + l.halo.w / 2).toBe(1194 / 2);
    expect(l.end.w).toBe(355);
  });

  test('a 360 × 640 Android turned, with the 3-button bar on the right (640 × 360, right 48): the ring, 272 pt, the link above the navigation button; with the status bar too the column is too short for it and it goes in the band line', () => {
    const l = L({ width: 640, height: 360, insets: { ...ZERO, right: 48 } });
    expect(l).toMatchObject({ orientation: 'landscape', compact: false, halo: { w: 272, ring: true }, notDriving: { x: 416, y: 96, w: 160, h: 44 } });
    expect(l.nav.w).toBe(96);
    expect(l.numeralPt2).toBeGreaterThanOrEqual(96);
    const statusBar = L({ width: 640, height: 360, insets: { ...ZERO, top: 24, right: 48 } });
    expect(statusBar).toMatchObject({ compact: false, halo: { w: 272, ring: true }, notDriving: 'line' });
    expect(L({ width: 600, height: 400 })).toMatchObject({ compact: false, halo: { w: 280, ring: true } });
  });

  test('landscape falls to compact only when the middle cannot hold a 220 pt ring, or the right column its stack', () => {
    // frameW - 32 - 96 - 160 >= 220 from width 540; the band, navigation and End stack (260 pt) from height 288
    expect(L({ width: 540, height: 400 })).toMatchObject({ compact: false, halo: { w: 220 } });
    expect(L({ width: 538, height: 400 })).toMatchObject({ compact: true });
    expect(L({ width: 700, height: 288 })).toMatchObject({ compact: false, halo: { w: 260 } });
    expect(L({ width: 700, height: 286 })).toMatchObject({ compact: true });
  });

  test('portrait: the emergency button under the sign, centred on it, 64 pt, dropped over the halo box’s corner with its face 20 pt clear of the compass; the band starts a gap right of it', () => {
    for (const units of ['mi', 'km'] as const) {
      const l = L({ width: 393, height: 852, insets: { ...ZERO, top: 59, bottom: 34 }, units });
      expect([l.sos.w, l.sos.h]).toEqual([64, 64]);
      expect(Math.abs(l.sos.x + l.sos.w / 2 - (l.sign.x + l.sign.w / 2))).toBeLessThanOrEqual(0.5);
      expect(l.sos.y).toBeGreaterThanOrEqual(l.sign.y + l.sign.h + 8);
      // half the way up from its lowest spot (over the halo box's corner) to the sign's foot
      expect(l.sos.y).toBe(units === 'mi' ? 204 : 200);
      expect(l.sos.y + l.sos.h / 2 - (l.band.y + l.band.h / 2)).toBeGreaterThanOrEqual(0);
      expect(overlap(l.sos, l.halo)).toBe(true);
      expect(faceClearance(l.sos, l.halo)).toBeGreaterThanOrEqual(HUD_SOS_HALO_CLEAR_PT - 0.5);
      expect(l.band.x).toBe(l.sos.x + l.sos.w + 12);
      expect(l.band.x + l.band.w).toBe(l.row.x + l.row.w);
      // the panels start under it: they never cover the button
      expect(l.panel.y).toBe(l.sos.y + l.sos.h + 8);
      expect(l.sosPanel).toEqual(l.panel);
    }
  });

  test('landscape: the emergency button a gap under the sign, centred on it; a short window lifts the sign so the button stays in the frame', () => {
    const l = L({ width: 700, height: 288 });
    expect(l).toMatchObject({ orientation: 'landscape', compact: false });
    expect(l.sos.y).toBe(l.sign.y + l.sign.h + 12);
    expect(Math.abs(l.sos.x + l.sos.w / 2 - (l.sign.x + l.sign.w / 2))).toBeLessThanOrEqual(0.5);
    expect(l.sos.y + l.sos.h).toBeLessThanOrEqual(288 - 16);
    expect(l.sign.y).toBeGreaterThanOrEqual(12);
  });

  test('compact: the emergency button at the band’s left end when the band keeps 160 pt, else at the right end of End’s row with End a gap short of it', () => {
    const wide = L({ width: 600, height: 240 });
    expect(wide.compact).toBe(true);
    expect(wide.sos.x + wide.sos.w + 8).toBe(wide.band.x);
    expect(wide.band.w).toBeGreaterThanOrEqual(HUD_COMPACT_BAND_MIN_PT);
    expect(wide.sos.y).toBe(wide.nav.y);
    const narrow = L({ width: 412, height: 300 });
    expect(narrow.compact).toBe(true);
    expect(narrow.sos).toMatchObject({ x: 412 - 16 - 64, w: 64, h: 64 });
    expect(narrow.end).toMatchObject({ x: 16, w: 412 - 32 - 72 });
    expect(narrow.sos.y + 32).toBe(narrow.end.y + narrow.end.h / 2);
  });

  test('compact: the emergency panel runs from the top of the frame down to End, right of the emergency button (or from the left edge when the button is by End), up to the navigation button', () => {
    const wide = L({ width: 600, height: 240 });
    expect(wide.sosPanel).toEqual({ x: wide.sos.x + 64 + 8, y: 12, w: wide.nav.x - 8 - (wide.sos.x + 64 + 8), h: wide.end.y - 8 - 12 });
    // the shared slot under the row is far shorter there
    expect(wide.panel.h).toBeLessThan(wide.sosPanel.h);
    const narrow = L({ width: 412, height: 300 });
    expect(narrow.sosPanel).toEqual({ x: 16, y: 12, w: narrow.nav.x - 8 - 16, h: narrow.end.y - 8 - 12 });
    // outside compact windows it is the shared slot
    const phone = L({ width: 393, height: 852, insets: { ...ZERO, top: 59, bottom: 34 } });
    expect(phone.sosPanel).toEqual(phone.panel);
    const turned = L({ width: 852, height: 393 });
    expect(turned.sosPanel).toEqual(turned.panel);
  });

  test('a DashPal paired: an 88 pt chip slot at the band right; the line beside it, never under it', () => {
    const l = L({ width: 393, height: 852, chip: true });
    expect(l.chip).toEqual({ x: l.band.x + l.band.w - 88, y: l.band.y, w: 88, h: 56 });
    expect(overlap(l.chip!, l.line)).toBe(false);
    expect(L({ width: 393, height: 852 }).chip).toBeNull();
  });
});

describe('invariants across windows', () => {
  const windows: [number, number][] = [];
  for (let w = 280; w <= 430; w += 10) for (let h = 320; h <= 932; h += 24) windows.push([w, h]);
  const insetSets = [ZERO, { top: 47, bottom: 34, left: 0, right: 0 }, { top: 24, bottom: 48, left: 0, right: 0 }];
  const cases: { w: number; h: number; ins: typeof ZERO; chip: boolean; units: 'mi' | 'km' }[] = [];
  for (const [w, h] of windows)
    for (const ins of insetSets) {
      cases.push({ w, h, ins, chip: true, units: 'mi' });
      // landscape: the same window turned (the insets move to the sides)
      // (side insets only on a window as wide as a phone turned on its side)
      const side = h >= 568 ? ins.top : 0;
      cases.push({ w: h, h: w, ins: { top: 0, bottom: ins.bottom > 0 && h >= 568 ? 21 : 0, left: side, right: side }, chip: false, units: 'km' });
      // an Android phone turned, its 3-button bar on one side, the status bar on top
      if (h >= 568) cases.push({ w: h, h: w, ins: { top: 24, bottom: 0, left: 0, right: 48 }, chip: true, units: 'mi' });
    }
  // Screens wider or squarer than a phone: an iPhone Duo's outer screen (466 × 678, its camera and
  // status bar in a side column, so a lopsided side inset, or a top one) and inner screen (669 × 951,
  // either way up), the largest Pro Max, Android foldables' cover and inner screens and tablet-sized
  // windows, each with and without a DashPal and in both units.
  const devices: { w: number; h: number; ins: typeof ZERO }[] = [
    { w: 466, h: 678, ins: ZERO },
    { w: 466, h: 678, ins: { top: 0, bottom: 20, left: 0, right: 84 } },
    { w: 466, h: 678, ins: { top: 82, bottom: 20, left: 0, right: 0 } },
    { w: 678, h: 466, ins: { top: 0, bottom: 20, left: 84, right: 0 } },
    { w: 669, h: 951, ins: { top: 24, bottom: 20, left: 0, right: 0 } },
    { w: 951, h: 669, ins: { top: 24, bottom: 20, left: 0, right: 0 } },
    { w: 440, h: 956, ins: { top: 62, bottom: 34, left: 0, right: 0 } },
    { w: 344, h: 882, ins: { top: 32, bottom: 24, left: 0, right: 0 } },
    { w: 673, h: 841, ins: { top: 32, bottom: 24, left: 0, right: 0 } },
    { w: 841, h: 673, ins: { top: 24, bottom: 24, left: 0, right: 0 } },
    { w: 600, h: 960, ins: { top: 24, bottom: 48, left: 0, right: 0 } },
    { w: 1280, h: 800, ins: { top: 24, bottom: 48, left: 0, right: 0 } },
    { w: 800, h: 1280, ins: { top: 24, bottom: 48, left: 0, right: 0 } },
  ];
  for (const d of devices)
    for (const chip of [true, false])
      for (const units of ['mi', 'km'] as const) cases.push({ ...d, chip, units });

  test('End is always fully inside the window (every window from 280 × 320, both orientations, any insets), 76 pt tall (64 to 76 when compact), its knob a 64 pt target', () => {
    for (const c of cases) {
      const l = L({ width: c.w, height: c.h, insets: c.ins, chip: c.chip, units: c.units });
      if (!inside(l.end, c.w, c.h)) throw new Error(`End outside ${c.w}x${c.h} ${JSON.stringify(c.ins)}: ${JSON.stringify(l.end)}`);
      if (l.compact) {
        expect(l.end.h).toBeGreaterThanOrEqual(64);
        expect(l.end.h).toBeLessThanOrEqual(76);
      } else expect(l.end.h).toBe(76);
      // a landscape End shares its column with the navigation button: at least 160 wide; a compact
      // one gives the emergency button its room in a narrow window (176 at 280 wide)
      expect(l.end.w).toBeGreaterThanOrEqual(l.orientation === 'landscape' && !l.compact ? 160 : l.compact ? 176 : 200);
      expect(l.end.w).toBeLessThanOrEqual(420);
    }
  });

  test('the sign’s print always fits inside it, two digits and "-" at full size in both units, three in km/h shrunk only to clear the ring: every window, both orientations, any insets and font scale (user report: the sign looked empty on the driving screen)', () => {
    for (const c of cases)
      for (const fontScale of [1, 2, 3])
        for (const units of ['mi', 'km'] as const) {
          const l = L({ width: c.w, height: c.h, insets: c.ins, chip: c.chip, units, fontScale });
          const at = `${units} ${c.w}x${c.h} x${fontScale}: sign ${l.sign.w}x${l.sign.h}`;
          // the sign tests' invariants cover every height from 64 to 144
          if (l.sign.h < 64 || l.sign.h > 144) throw new Error(`a sign outside 64 to 144 pt at ${at}`);
          for (const v of ['88', '-', units === 'km' ? '888' : '88']) {
            const m = signMetrics(units, l.sign.h, v);
            expect([m.width, m.height]).toEqual([l.sign.w, l.sign.h]);
            if (numeralWidthEm(v) * m.numeralPt > m.textW) throw new Error(`"${v}" overflows at ${at}`);
            if (v.length <= 2 && m.numeralPt !== m.numeralFullPt) throw new Error(`"${v}" shrinks at ${at}`);
            if (m.numeralPt < (v.length <= 2 ? 30 : 0.85 * m.numeralFullPt)) throw new Error(`"${v}" at ${m.numeralPt} pt is too small at ${at}`);
          }
        }
  });

  test('every rect is on whole points (and every numeral size whole): every window, both orientations, any insets and font scale, fractional insets too', () => {
    const extra = [
      { w: 393, h: 852, ins: { top: 59.33, bottom: 34.5, left: 0, right: 0 } },
      { w: 852, h: 393, ins: { top: 0, bottom: 20.67, left: 59.5, right: 59.5 } },
      { w: 412.5, h: 300.25, ins: ZERO },
    ];
    for (const c of [...cases, ...extra.map((e) => ({ ...e, chip: true, units: 'mi' as const }))])
      for (const fontScale of [1, 1.18, 1.6, 2]) {
        const l = L({ width: c.w, height: c.h, insets: c.ins, chip: c.chip, units: c.units, fontScale });
        const rects: [string, Rect][] = [
          ['band', l.band],
          ['line', l.line],
          ['halo', l.halo],
          ['row', l.row],
          ['sign', l.sign],
          ['nav', l.nav],
          ['end', l.end],
          ['sos', l.sos],
          ['panel', l.panel],
          ['sosPanel', l.sosPanel],
        ];
        if (l.chip) rects.push(['chip', l.chip]);
        if (l.notDriving !== 'line') rects.push(['notDriving', l.notDriving]);
        if (l.weather !== 'line') rects.push(['weather', l.weather]);
        for (const [name, r] of rects)
          for (const v of [r.x, r.y, r.w, r.h]) if (!Number.isInteger(v)) throw new Error(`${name} ${JSON.stringify(r)} at ${c.w}x${c.h} ${JSON.stringify(c.ins)} x${fontScale}`);
        if (l.halo.ring) expect(l.halo.w).toBe(l.halo.h);
        for (const pt of [l.numeralPt2, l.numeralPt3]) expect(Number.isInteger(pt)).toBe(true);
        // the speed readout's own boxes for those sizes are whole too
        for (const [s, pt] of [
          ['8', l.numeralPt2],
          ['88', l.numeralPt2],
          ['-', l.numeralPt2],
          ['188', l.numeralPt3],
        ] as const) {
          expect(Number.isInteger(numeralBoxWidth(s, pt))).toBe(true);
          expect(Number.isInteger(numeralLineHeight(pt))).toBe(true);
        }
      }
  });

  test('nothing overlaps: band items, the link, sign, End and navigation never meet each other or the halo ring', () => {
    for (const c of cases) {
      const l = L({ width: c.w, height: c.h, insets: c.ins, chip: c.chip, units: c.units });
      const items: [string, Rect][] = [
        ['band', l.band],
        ['sign', l.sign],
        ['end', l.end],
        ['nav', l.nav],
        ['sos', l.sos],
      ];
      if (l.notDriving !== 'line') items.push(['notDriving', l.notDriving]);
      if (l.weather !== 'line') {
        items.push(['weather', l.weather]);
        // a gap under the halo's box, and 10 pt above the link's row (its touch slop stays off it) or a gap above End
        expect(l.weather.y).toBeGreaterThanOrEqual(l.halo.y + l.halo.h + 12 - 1e-9);
        if (l.notDriving !== 'line') expect(l.weather.y + l.weather.h + 10).toBeLessThanOrEqual(l.notDriving.y + 1e-9);
        else expect(l.weather.y + l.weather.h + 12).toBeLessThanOrEqual(l.end.y + 1e-9);
        expect(l.halo.w).toBeGreaterThanOrEqual(HUD_WEATHER_MIN_HALO_PT);
      }
      for (let a = 0; a < items.length; a += 1)
        for (let b = a + 1; b < items.length; b += 1)
          if (overlap(items[a]![1], items[b]![1])) throw new Error(`${items[a]![0]} meets ${items[b]![0]} at ${c.w}x${c.h}`);
      if (l.halo.ring) for (const [name, r] of items) if (hitsCircle(r, l.halo)) throw new Error(`${name} meets the halo at ${c.w}x${c.h}`);
      if (l.chip) expect(overlap(l.chip, l.line)).toBe(false);
      // the navigation list (and the waiting panels) never cover the navigation button, the link or End
      expect(overlap(l.panel, l.nav)).toBe(false);
      expect(overlap(l.panel, l.end)).toBe(false);
      if (l.notDriving !== 'line') expect(overlap(l.panel, l.notDriving)).toBe(false);
      expect(inside(l.panel, c.w, c.h)).toBe(true);
      if (l.orientation === 'landscape' && !l.compact) {
        expect(l.sign.x + l.sign.w).toBeLessThanOrEqual(l.halo.x + 1e-9);
        expect(l.nav.x).toBeGreaterThanOrEqual(l.halo.x + l.halo.w - 1e-9);
      }
      // the sign and the nav rect sit in the top row, above the band and (in portrait) the halo; End is the lowest thing
      expect(l.sign.y).toBeGreaterThanOrEqual(l.row.y - 1e-9);
      expect(l.sign.y + l.sign.h).toBeLessThanOrEqual(l.row.y + l.row.h + 1e-9);
      if (l.orientation === 'portrait') {
        expect(l.halo.y).toBeGreaterThanOrEqual(l.row.y + l.row.h - 1e-9);
        expect(l.end.y).toBeGreaterThanOrEqual(l.halo.y + l.halo.h - 1e-9);
      }
      // the nav rect holds the 64 pt circle and its caption, within the row
      expect(l.nav.w).toBeGreaterThanOrEqual(64);
      expect(l.nav.w).toBeLessThanOrEqual(HUD_NAV_W_PT);
      // the 80 pt circle's slot, or the 64 pt one's in a compact window
      expect(l.nav.h).toBe(l.compact ? HUD_COMPACT_NAV_H_PT : HUD_NAV_H_PT);
      expect(l.nav.y).toBeGreaterThanOrEqual(l.row.y - 1e-9);
      expect(l.nav.y + l.nav.h).toBeLessThanOrEqual(l.row.y + l.row.h + 1e-9);
    }
  });

  test('the emergency button: a 64 pt square inside the window in every case, never under the panel, never meeting the halo, the band, the sign, End, the navigation button or the link, at least 8 pt from each button', () => {
    for (const c of cases)
      for (const fontScale of [1, 2]) {
        const l = L({ width: c.w, height: c.h, insets: c.ins, chip: c.chip, units: c.units, fontScale });
        const at = `${c.w}x${c.h} ${JSON.stringify(c.ins)} x${fontScale}: ${JSON.stringify(l.sos)}`;
        expect([l.sos.w, l.sos.h]).toEqual([HUD_SOS_PT, HUD_SOS_PT]);
        if (!inside(l.sos, c.w, c.h)) throw new Error(`the emergency button outside the window at ${at}`);
        const others: [string, Rect][] = [
          ['panel', l.panel],
          ['sosPanel', l.sosPanel],
          ['band', l.band],
          ['line', l.line],
          ['sign', l.sign],
        ];
        if (l.chip) others.push(['chip', l.chip]);
        if (l.notDriving !== 'line') others.push(['notDriving', grow(l.notDriving, 10)]);
        for (const [name, r] of others) if (overlap(l.sos, r)) throw new Error(`the emergency button meets ${name} at ${at}`);
        // a portrait button may sit over the halo box's corner, its face 20 pt clear of the compass; elsewhere clear of the box
        if (l.orientation === 'portrait' && !l.compact) {
          if (faceClearance(l.sos, l.halo) < HUD_SOS_HALO_CLEAR_PT - 0.5) throw new Error(`the emergency button within 20 pt of the compass at ${at}`);
        } else if (overlap(l.sos, l.halo)) throw new Error(`the emergency button meets halo at ${at}`);
        if (l.halo.ring && hitsCircle(l.sos, l.halo)) throw new Error(`the emergency button meets the ring at ${at}`);
        // the navigation button's 8 pt slop and End's swipe never reach it
        for (const [name, r] of [
          ['nav', l.nav],
          ['end', l.end],
        ] as const)
          if (overlap(grow(l.sos, 8), r)) throw new Error(`the emergency button within 8 pt of ${name} at ${at}`);
      }
  });

  test('the emergency panel always has room for "Call 911" (its 72 pt button inside the 16 pt padding and border, at least 120 pt wide inside), never covering the emergency button, the navigation button, the link or End: every window, both orientations, any insets, font scales 1 and 2', () => {
    for (const c of cases)
      for (const fontScale of [1, 2]) {
        const l = L({ width: c.w, height: c.h, insets: c.ins, chip: c.chip, units: c.units, fontScale });
        const at = `${c.w}x${c.h} ${JSON.stringify(c.ins)} x${fontScale}: ${JSON.stringify(l.sosPanel)}`;
        if (!inside(l.sosPanel, c.w, c.h)) throw new Error(`the emergency panel outside the window at ${at}`);
        if (l.sosPanel.h - 2 * 17 < SOS_CALL_H_PT) throw new Error(`no room for Call 911 at ${at}`);
        if (l.sosPanel.w - 2 * 17 < 120) throw new Error(`the emergency panel too narrow at ${at}`);
        const keep: [string, Rect][] = [
          ['sos', l.sos],
          ['nav', l.nav],
          ['end', l.end],
        ];
        if (l.notDriving !== 'line') keep.push(['notDriving', l.notDriving]);
        for (const [name, r] of keep) if (overlap(l.sosPanel, r)) throw new Error(`the emergency panel covers ${name} at ${at}`);
      }
  });

  test('outside compact windows: a ring of at least 220 pt, two-digit numerals at least 96 pt (120 from 360 wide), "188" inside the chord', () => {
    for (const c of cases) {
      const l = L({ width: c.w, height: c.h, insets: c.ins, chip: c.chip, units: c.units });
      if (l.compact) continue;
      expect(l.halo.w).toBeGreaterThanOrEqual(220);
      expect(l.halo.w).toBe(l.halo.h);
      expect(l.numeralPt2).toBeGreaterThanOrEqual(96);
      if (l.orientation === 'portrait' && c.w >= 360 && l.halo.w >= 328) expect(l.numeralPt2).toBeGreaterThanOrEqual(120);
      const rc = haloGeometry(l.halo.w).rc;
      expect(((3 * 0.535 * l.numeralPt3) / 2) ** 2 + (0.357 * l.numeralPt3) ** 2).toBeLessThanOrEqual((0.94 * rc) ** 2);
    }
  });

  test('the "Not driving?" row: in portrait directly above End with the halo over it, turned directly above the navigation button; compact windows use the band line', () => {
    let rows = 0;
    let lines = 0;
    for (const c of cases) {
      const l = L({ width: c.w, height: c.h, insets: c.ins, chip: c.chip, units: c.units });
      if (l.notDriving === 'line') {
        lines += 1;
        continue;
      }
      rows += 1;
      const r = l.notDriving;
      expect(l.compact).toBe(false);
      expect(r.h).toBe(HUD_NOT_DRIVING_PT);
      expect(inside(r, c.w, c.h)).toBe(true);
      // its 64 pt touch box (10 pt of slop above and below) stays clear of End and the navigation button
      const touch = { x: r.x, y: r.y - 10, w: r.w, h: r.h + 20 };
      expect(overlap(touch, l.end)).toBe(false);
      expect(overlap(touch, l.nav)).toBe(false);
      if (l.orientation === 'portrait') {
        expect(r.y + r.h + 12).toBe(l.end.y);
        expect(l.halo.y + l.halo.h).toBeLessThanOrEqual(r.y + 1e-9);
      } else {
        expect(r.y + r.h + 12).toBe(l.nav.y);
        expect(r.y).toBeGreaterThanOrEqual(l.band.y + l.band.h);
        expect(r.x).toBe(l.band.x);
      }
    }
    for (const c of cases) {
      const l = L({ width: c.w, height: c.h, insets: c.ins, chip: c.chip, units: c.units });
      if (l.compact) expect(l.notDriving).toBe('line');
    }
    expect(rows).toBeGreaterThan(100);
    expect(lines).toBeGreaterThan(0);
  });

  test('a portrait window keeps the ring rather than the link’s row: the row goes to the band line only where the ring would not fit with it', () => {
    for (const c of cases) {
      const l = L({ width: c.w, height: c.h, insets: c.ins, chip: c.chip, units: c.units });
      if (l.orientation !== 'portrait' || l.compact || l.notDriving !== 'line') continue;
      // with the row the halo would fall under the 220 pt ring floor
      expect(l.halo.w).toBeLessThan(220 + HUD_NOT_DRIVING_PT);
    }
  });
});

/**
 * Where the readout really draws (SpeedReadout: its box centred in the halo box, the digits optically
 * centred in the box, the unit label hanging under them): the digits' top, the label's bottom.
 */
function readout(l: HudLayout, pt: number): { digitsTop: number; labelBottom: number } {
  const cy = l.halo.y + l.halo.h / 2;
  const boxTop = cy - numeralLineHeight(pt) / 2;
  return { digitsTop: cy - (DIGIT_HEIGHT_EM / 2) * pt, labelBottom: boxTop + unitTop(pt) + unitLineHeight(l.unitPt) };
}

describe('compact windows (§3.3)', () => {
  const compactWindows: [number, number, Partial<HudLayoutInput['insets']>][] = [
    [600, 300, {}],
    [412, 300, {}],
    [568, 320, {}],
    [500, 330, {}],
    [640, 300, { top: 24, right: 48 }],
    [300, 400, {}],
    [280, 320, {}],
    [320, 280, {}],
  ];
  for (let w = 280; w <= 700; w += 20) for (let h = 240; h <= 420; h += 10) compactWindows.push([w, h, {}]);
  test.each([1, 1.3, 1.6, 2])('font scale %p: the digits stay under the top row and the unit label above End; the numerals fit their box', (fontScale) => {
    let compact = 0;
    for (const [width, height, ins] of compactWindows) {
      const l = L({ width, height, insets: { ...ZERO, ...ins }, fontScale });
      if (!l.compact) continue;
      // the emergency button inside the window, clear of everything, in the smallest windows too
      const where = `${width}x${height} ${JSON.stringify(ins)} @${fontScale}`;
      if (!inside(l.sos, width, height)) throw new Error(`the emergency button outside the window at ${where}`);
      for (const r of [l.halo, l.band, l.sign, grow(l.nav, 8), grow(l.end, 8), l.panel]) if (overlap(l.sos, r)) throw new Error(`the emergency button meets ${JSON.stringify(r)} at ${where}`);
      // Too short for the top row, a 64 pt End and the label alone (280 x 240 at 2x): nothing readable fits.
      if (l.end.y - 8 - (l.row.y + l.row.h + 8) < SPEED_UNIT_GAP_PT + unitLineHeight(l.unitPt)) continue;
      compact += 1;
      for (const [pt, digits] of [
        [l.numeralPt2, 2],
        [l.numeralPt3, 3],
      ] as const) {
        const r = readout(l, pt);
        const at = `${width}x${height} ${JSON.stringify(ins)} @${fontScale} ${digits} digits`;
        if (r.labelBottom > l.end.y + 1e-9) throw new Error(`label ${r.labelBottom} over End ${l.end.y} at ${at}`);
        if (r.digitsTop < l.row.y + l.row.h - 1e-9) throw new Error(`digits over the top row at ${at}`);
        if (digits * DIGIT_ADVANCE_EM * pt > l.halo.w + 1e-9) throw new Error(`${digits} digits wider than their box at ${at}`);
      }
    }
    expect(compact).toBeGreaterThan(20);
  });

  test('412 × 300 (a third of a split screen): the box is the full width, the band between the sign and navigation, the label 8 pt clear of End', () => {
    const l = L({ width: 412, height: 300 });
    expect(l.compact).toBe(true);
    expect(l.halo).toMatchObject({ x: 16, w: 380, ring: false });
    // End gives the emergency button its room at its right
    expect(l.end).toMatchObject({ w: 308, h: 76 });
    expect(l.band.x).toBeGreaterThanOrEqual(l.sign.x + l.sign.w);
    expect(l.band.x + l.band.w).toBeLessThanOrEqual(l.nav.x);
    expect(l.numeralPt2).toBe(86);
    const clear = l.end.y - readout(l, l.numeralPt2).labelBottom;
    expect(clear).toBeGreaterThanOrEqual(8);
    expect(clear).toBeLessThan(9);
  });

  test('300 × 400: compact, no ring, the link in the band line, End pinned at the bottom', () => {
    const l = L({ width: 300, height: 400 });
    expect(l.compact).toBe(true);
    expect(l.halo.ring).toBe(false);
    expect(l.notDriving).toBe('line');
    expect(l.row.h).toBe(88);
    expect(l.end.y).toBe(400 - 16 - 76);
    expect(l.numeralPt2).toBeGreaterThan(0);
    expect(l.numeralPt3).toBeLessThan(l.numeralPt2);
  });

  test('a compact window too short for a 76 pt End and readable numerals gives End back, never under 64', () => {
    const tiny = L({ width: 280, height: 240, fontScale: 2 });
    expect(tiny.compact).toBe(true);
    expect(tiny.end.h).toBe(64);
    expect(tiny.end.y + tiny.end.h).toBe(240 - 16);
    const between = L({ width: 412, height: 262 });
    expect(between.compact).toBe(true);
    expect(between.end.h).toBeGreaterThan(64);
    expect(between.end.h).toBeLessThan(76);
    expect(L({ width: 412, height: 300 }).end.h).toBe(76);
  });

  test('a short wide window (600 × 240) is compact too, End inside; at 600 × 300 a 272 pt ring fits', () => {
    const l = L({ width: 600, height: 240 });
    expect(l.compact).toBe(true);
    expect(inside(l.end, 600, 240)).toBe(true);
    expect(L({ width: 600, height: 300 })).toMatchObject({ compact: false, halo: { w: 272, ring: true } });
  });

  test('a larger font scale grows the unit label and shrinks the numerals, never the halo', () => {
    const one = L({ width: 360, height: 780 });
    const two = L({ width: 360, height: 780, fontScale: 2 });
    expect(two.halo.w).toBe(one.halo.w);
    expect(two.unitPt).toBe(40);
    expect(two.numeralPt2).toBeLessThan(one.numeralPt2);
    expect(L({ width: 360, height: 780, fontScale: 3 }).unitPt).toBe(40);
  });

  test('a nonsense window (0 × 0, NaN) never throws', () => {
    expect(() => L({ width: 0, height: 0 })).not.toThrow();
    expect(() => L({ width: Number.NaN, height: 500 })).not.toThrow();
  });
});

describe('snapRect', () => {
  test('a whole-point size is kept and the corner rounded (the halo stays square); a fractional size snaps both edges', () => {
    expect(snapRect({ x: 16.5, y: 262.5, w: 361, h: 361, ring: true })).toEqual({ x: 17, y: 263, w: 361, h: 361, ring: true });
    expect(snapRect({ x: 181.33333333333334, y: 12, w: 82.66666666666667, h: 104 })).toEqual({ x: 181, y: 12, w: 83, h: 104 });
    expect(snapRect({ x: 0.2, y: 0.4, w: 0.2, h: 0.05 })).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  test('edges that touch, sit apart or nest before snapping still do after (rounding keeps their order)', () => {
    const at = [0, 0.25, 0.5, 0.75, 1 / 3, 2 / 3, 0.4999999999999, 0.5000000001];
    for (const a of at)
      for (const b of at)
        for (const w of [10, 10.5, 82.66666666666667]) {
          const left = { x: 100 + a, y: 50 + b, w, h: w };
          // a rect starting where `left` ends, and one 12 pt further on
          const touching = { x: left.x + w, y: left.y + w, w: 7, h: 7 };
          const apart = { x: left.x + w + 12, y: left.y + w + 12, w: 7, h: 7 };
          const [l, t, p] = [snapRect(left), snapRect(touching), snapRect(apart)];
          expect(l.x + l.w).toBe(t.x);
          expect(l.y + l.h).toBe(t.y);
          expect(p.x - (l.x + l.w)).toBe(12);
          expect(p.y - (l.y + l.h)).toBe(12);
        }
  });
});
