/** @jest-environment node */
// Drives over real roads from OpenStreetMap (© OpenStreetMap contributors, ODbL; fetched from the
// OSM API on 2026-10-20, and NE 8th St on 2026-11-29) through the device client, the way the drive host uses it: roads that
// showed "-" on the sign although each carries a posted limit.
import { speedingLine } from '@scoring';

import { limitActionable, limitShown } from '@/core/detectors/common';
import type { LimitSample } from '@/core/engine/types';
import type { SpeedLimitApi } from '@/core/speedLimits/api';
import { createSpeedLimitClient, SIGN_ONLY_CONFIDENCE, type SpeedLimitClient } from '@/core/speedLimits/client';
import { normalizeDeg } from '@/core/speedLimits/geometry';
import { matchLimit } from '@/core/speedLimits/match';
import { candidatesNear, decodeTile } from '@/core/speedLimits/store';
import { tileFor, tileKey } from '@/core/speedLimits/tiles';
import type { LimitSegment, TileBatchResponse } from '@/core/speedLimits/wire';
import { createSqlJsDb } from '@/data/db/__fixtures__/sqljsDriver';
import { migrate } from '@/data/db/migrate';
import { encodePolyline } from '@/lib/polyline';
import { mpsToMph } from '@/lib/units';

type Way = { id: number; highway: string; mph: number | null; oneway: -1 | 0 | 1; line: [number, number][] };

/**
 * I-405 northbound through NE 8th St, Bellevue: the 60 mph mainline (310012621, 623957745,
 * 736892506) with its untagged ramps merging and leaving within 10 m, and the southbound
 * carriageway about 25 m west.
 */
const I405: Way[] = [
  { id: 310012621, highway: 'motorway', mph: 60, oneway: 1, line: [[47.607413, -122.187368], [47.607761, -122.187573], [47.608514, -122.187907], [47.608827, -122.188043], [47.609218, -122.188185], [47.609463, -122.188254], [47.609908, -122.18835], [47.610237, -122.188423], [47.610804, -122.18849], [47.611258, -122.188508], [47.611627, -122.188517], [47.612348, -122.188503]] },
  { id: 623957745, highway: 'motorway', mph: 60, oneway: 1, line: [[47.612348, -122.188503], [47.613195, -122.1885], [47.613588, -122.1885], [47.615417, -122.1885], [47.616574, -122.188516]] },
  { id: 736892506, highway: 'motorway', mph: 60, oneway: 1, line: [[47.616574, -122.188516], [47.616903, -122.18852], [47.618395, -122.188539], [47.619869, -122.188533], [47.620423, -122.18853], [47.621378, -122.188522]] },
  { id: 531674824, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.609717, -122.188148], [47.610133, -122.188259], [47.610358, -122.188299], [47.611111, -122.188325], [47.612633, -122.188215]] },
  { id: 454826562, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.612348, -122.188503], [47.615316, -122.188671], [47.61539, -122.188675]] },
  { id: 531669522, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.609717, -122.188148], [47.610371, -122.188212], [47.610641, -122.18821], [47.610873, -122.188187], [47.612054, -122.18805], [47.612807, -122.187962], [47.613287, -122.18791], [47.613671, -122.187914], [47.61384, -122.187946], [47.614088, -122.188026], [47.614375, -122.188141], [47.614596, -122.188177], [47.615085, -122.188195]] },
  { id: 995574460, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.614403, -122.188253], [47.614507, -122.188264], [47.615404, -122.188342], [47.61636, -122.188397], [47.616574, -122.188516]] },
  { id: 531651939, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.615085, -122.188195], [47.615496, -122.188264], [47.616208, -122.188273], [47.617237, -122.188317]] },
  { id: 30615045, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.615485, -122.188676], [47.61691, -122.188685], [47.618229, -122.188695], [47.619585, -122.188676], [47.62033, -122.188673], [47.621097, -122.188681], [47.622098, -122.188539]] },
  { id: 428073561, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.619738, -122.188902], [47.616913, -122.188801], [47.615607, -122.188754], [47.615485, -122.18875]] },
  { id: 30615048, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.61539, -122.188748], [47.613306, -122.188734], [47.613015, -122.188745], [47.611948, -122.188844]] },
  { id: 880540177, highway: 'motorway', mph: 60, oneway: 1, line: [[47.616472, -122.188971], [47.615226, -122.188946], [47.613219, -122.188895], [47.611948, -122.188844]] },
  { id: 428073513, highway: 'motorway', mph: 60, oneway: 1, line: [[47.611584, -122.188828], [47.610727, -122.188747], [47.610284, -122.188681], [47.609974, -122.188604], [47.609376, -122.188466], [47.608511, -122.188187], [47.607707, -122.187853]] },
];

/** Pacific Highway (SR 99) southbound at 196th St SW, Lynnwood, and its 35 mph slip ramp (289492488) onto 196th. */
const LYNNWOOD: Way[] = [
  { id: 289487329, highway: 'trunk', mph: 45, oneway: 1, line: [[47.822139, -122.314358], [47.822012, -122.314457], [47.821557, -122.314845]] },
  { id: 289492488, highway: 'trunk_link', mph: 35, oneway: 1, line: [[47.821557, -122.314845], [47.821476, -122.314972], [47.821412, -122.315077], [47.82134, -122.315232], [47.821307, -122.315325], [47.821268, -122.315468], [47.821234, -122.315713]] },
  { id: 428284370, highway: 'trunk', mph: 45, oneway: 1, line: [[47.821557, -122.314845], [47.821324, -122.315057], [47.821299, -122.315078], [47.821225, -122.315138]] },
  { id: 289492490, highway: 'trunk', mph: 45, oneway: 1, line: [[47.821225, -122.315138], [47.821191, -122.315168], [47.821128, -122.315224]] },
  { id: 1047121713, highway: 'primary', mph: 35, oneway: 1, line: [[47.821225, -122.315138], [47.821226, -122.315305], [47.821234, -122.315713]] },
  { id: 1047121714, highway: 'primary', mph: 35, oneway: 1, line: [[47.821234, -122.315713], [47.821244, -122.316352]] },
  { id: 428073428, highway: 'primary', mph: 35, oneway: 1, line: [[47.821135, -122.31571], [47.82113, -122.315448], [47.821132, -122.315396], [47.821128, -122.315224]] },
  { id: 428074289, highway: 'trunk', mph: 45, oneway: 1, line: [[47.821128, -122.315224], [47.821066, -122.315283], [47.820873, -122.315446], [47.819847, -122.316336]] },
];

/**
 * NE 8th St westbound (30 mph) at I-405, Bellevue, its untagged on-ramp north (132147575) and the
 * collector it joins (967566387, 967566386, untagged) beside the 60 mph northbound mainline, with
 * the roads around them: the eastbound carriageway, the other ramps and loops, NE 10th St.
 */
const NE8: Way[] = [
  { id: 6330434, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.619516, -122.189085], [47.619198, -122.189136], [47.61901, -122.18919], [47.618876, -122.189266], [47.618783, -122.189341]] },
  { id: 6334468, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.61725, -122.18775], [47.617181, -122.187285], [47.617134, -122.187137], [47.617111, -122.187099], [47.617075, -122.187039], [47.616995, -122.186959], [47.616927, -122.186921], [47.616836, -122.186904], [47.616751, -122.186919], [47.616662, -122.18697], [47.616611, -122.18702], [47.616565, -122.187085], [47.61651, -122.187169], [47.616472, -122.187274], [47.616439, -122.187384], [47.61642, -122.187516], [47.616419, -122.187641], [47.616434, -122.18776], [47.61646, -122.18786], [47.616513, -122.187983], [47.616569, -122.188067], [47.616622, -122.188125], [47.616675, -122.188165], [47.616731, -122.188194], [47.616797, -122.188213], [47.616902, -122.188248], [47.617237, -122.188317]] },
  { id: 26370149, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.617656, -122.188308], [47.618555, -122.188316], [47.619449, -122.188318]] },
  { id: 30265145, highway: 'primary', mph: 30, oneway: 1, line: [[47.617396, -122.189495], [47.617398, -122.189626]] },
  { id: 30615045, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.615485, -122.188676], [47.61691, -122.188685], [47.618229, -122.188695], [47.619585, -122.188676], [47.62033, -122.188673], [47.621097, -122.188681], [47.622098, -122.188539]] },
  { id: 30615115, highway: 'primary', mph: 30, oneway: 1, line: [[47.617381, -122.187953], [47.617383, -122.188157]] },
  { id: 48995748, highway: 'secondary', mph: 25, oneway: 0, line: [[47.61925, -122.188896], [47.61924, -122.188732], [47.619237, -122.188242]] },
  { id: 55481043, highway: 'primary', mph: 30, oneway: 1, line: [[47.61727, -122.189482], [47.617252, -122.187959]] },
  { id: 55481045, highway: 'primary', mph: 30, oneway: 1, line: [[47.617293, -122.185675], [47.617383, -122.186057], [47.617385, -122.186448]] },
  { id: 103757285, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.619237, -122.188242], [47.61933, -122.188243], [47.620527, -122.188248], [47.62074, -122.188244]] },
  { id: 132147575, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.617385, -122.186448], [47.61743, -122.186656], [47.617482, -122.186747], [47.617557, -122.186817], [47.617625, -122.186841], [47.61782, -122.186858], [47.617917, -122.186874], [47.618008, -122.186906], [47.618083, -122.186962], [47.618138, -122.187022], [47.61823, -122.187148], [47.618334, -122.187342], [47.618584, -122.187867], [47.618639, -122.187973], [47.618717, -122.188068], [47.618797, -122.188141], [47.61891, -122.188208], [47.619035, -122.188247], [47.619449, -122.188318]] },
  { id: 160183269, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.617656, -122.188308], [47.61778, -122.188261], [47.617911, -122.188215], [47.617996, -122.188159], [47.618061, -122.188083], [47.618119, -122.18798], [47.618157, -122.187866], [47.618188, -122.18774], [47.618195, -122.187643], [47.61819, -122.187522], [47.618174, -122.187403], [47.618146, -122.187301], [47.618097, -122.187197], [47.618038, -122.187112], [47.617978, -122.187049], [47.61789, -122.186995], [47.617818, -122.186969], [47.617742, -122.186968], [47.61766, -122.186983], [47.617593, -122.18701], [47.61752, -122.187074], [47.617486, -122.187139], [47.617452, -122.187234], [47.617379, -122.187755]] },
  { id: 169303085, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.617455, -122.189507], [47.617504, -122.190023], [47.617536, -122.19012], [47.61759, -122.190237], [47.617647, -122.190309], [47.617707, -122.19036], [47.617786, -122.1904], [47.617882, -122.190413], [47.617979, -122.190389], [47.618044, -122.190351], [47.618101, -122.190299], [47.618159, -122.19022], [47.618206, -122.190121], [47.618237, -122.19002], [47.618252, -122.189923], [47.618257, -122.189836], [47.618243, -122.189686], [47.618213, -122.189573], [47.618166, -122.189469], [47.618118, -122.189391], [47.618067, -122.189333], [47.618002, -122.189281], [47.617937, -122.189244], [47.617635, -122.18918]] },
  { id: 428073519, highway: 'secondary', mph: 25, oneway: 0, line: [[47.619237, -122.187939], [47.619239, -122.187769]] },
  { id: 428073522, highway: 'secondary', mph: 25, oneway: 0, line: [[47.619237, -122.188242], [47.619237, -122.187939]] },
  { id: 428073537, highway: 'primary', mph: 30, oneway: 1, line: [[47.617385, -122.188358], [47.617393, -122.189213]] },
  { id: 428073553, highway: 'primary', mph: 30, oneway: 1, line: [[47.617252, -122.187959], [47.61725, -122.18775]] },
  { id: 428073561, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.619738, -122.188902], [47.616913, -122.188801], [47.615607, -122.188755], [47.615485, -122.18875]] },
  { id: 513238692, highway: 'primary', mph: 30, oneway: 1, line: [[47.61725, -122.18775], [47.617248, -122.187418], [47.617255, -122.187171]] },
  { id: 513238696, highway: 'primary', mph: 30, oneway: 1, line: [[47.617379, -122.187755], [47.617381, -122.187953]] },
  { id: 513238699, highway: 'primary', mph: 30, oneway: 1, line: [[47.617383, -122.188157], [47.617385, -122.188358]] },
  { id: 513238704, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.619516, -122.189085], [47.617812, -122.189154], [47.617635, -122.18918]] },
  { id: 513238707, highway: 'primary', mph: 30, oneway: 1, line: [[47.617272, -122.189625], [47.61727, -122.189482]] },
  { id: 531651939, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.615085, -122.188195], [47.615496, -122.188265], [47.616208, -122.188273], [47.617237, -122.188317]] },
  { id: 531665400, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.617635, -122.18918], [47.61703, -122.189172]] },
  { id: 622462903, highway: 'motorway', mph: 60, oneway: 1, line: [[47.619738, -122.188902], [47.619099, -122.188926], [47.616917, -122.188982], [47.616472, -122.188971]] },
  { id: 623055162, highway: 'primary', mph: 30, oneway: 1, line: [[47.617385, -122.186448], [47.617379, -122.187755]] },
  { id: 623055163, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.617393, -122.189213], [47.617451, -122.189392], [47.617455, -122.189507]] },
  { id: 623957735, highway: 'motorway', mph: 60, oneway: 1, line: [[47.621456, -122.1889], [47.621223, -122.188896], [47.619738, -122.188902]] },
  { id: 736892506, highway: 'motorway', mph: 60, oneway: 1, line: [[47.616574, -122.188516], [47.616903, -122.18852], [47.618395, -122.188539], [47.619869, -122.188533], [47.620423, -122.18853], [47.621378, -122.188522]] },
  { id: 967452420, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.617237, -122.188317], [47.617656, -122.188308]] },
  { id: 967566386, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.619958, -122.188319], [47.621545, -122.188322], [47.622177, -122.188309], [47.623354, -122.18823]] },
  { id: 967566387, highway: 'motorway_link', mph: null, oneway: 1, line: [[47.619449, -122.188318], [47.619958, -122.188319]] },
  { id: 1058885032, highway: 'primary', mph: 30, oneway: 1, line: [[47.617393, -122.189213], [47.617396, -122.189495]] },
  { id: 1548748920, highway: 'primary', mph: 30, oneway: 1, line: [[47.617255, -122.187171], [47.617243, -122.186443]] },
  { id: 1548748924, highway: 'primary_link', mph: null, oneway: 1, line: [[47.617255, -122.187171], [47.617317, -122.186989]] },
  { id: 1548748925, highway: 'primary_link', mph: null, oneway: 1, line: [[47.617317, -122.186989], [47.617293, -122.185675]] },
];

const segments = (ways: Way[]): LimitSegment[] =>
  ways.map((w) => ({
    id: String(w.id),
    provider: 'osm',
    limitMph: w.mph,
    highway: w.highway,
    oneway: w.oneway,
    line: encodePolyline(w.line.map(([lat, lng]) => ({ lat, lng }))),
  }));

const M = 111_320;
const DEG = Math.PI / 180;

/** Positions every `stepM` along `line`, `offsetM` to the right of it, with the course there. */
function drive(line: [number, number][], stepM: number, offsetM: number): { lat: number; lng: number; course: number }[] {
  const out: { lat: number; lng: number; course: number }[] = [];
  let carry = 0;
  for (let i = 0; i < line.length - 1; i += 1) {
    const [lat0, lng0] = line[i]!;
    const [lat1, lng1] = line[i + 1]!;
    const kx = Math.cos(lat0 * DEG) * M;
    const dx = (lng1 - lng0) * kx;
    const dy = (lat1 - lat0) * M;
    const len = Math.hypot(dx, dy);
    const course = normalizeDeg(Math.atan2(dx, dy) / DEG);
    for (let s = carry; s < len; s += stepM) {
      const x = (dx * s) / len + (dy / len) * offsetM;
      const y = (dy * s) / len - (dx / len) * offsetM;
      out.push({ lat: lat0 + y / M, lng: lng0 + x / kx, course });
    }
    carry = (((carry - len) % stepM) + stepM) % stepM;
  }
  return out;
}

const route = (...ways: Way[]): [number, number][] => ways.flatMap((w, i) => (i === 0 ? w.line : w.line.slice(1)));

/** The length of a line, m. */
function length(line: [number, number][]): number {
  let m = 0;
  for (let i = 0; i < line.length - 1; i += 1) {
    const [lat0, lng0] = line[i]!;
    const [lat1, lng1] = line[i + 1]!;
    m += Math.hypot((lng1 - lng0) * Math.cos(lat0 * DEG) * M, (lat1 - lat0) * M);
  }
  return m;
}

/** The point `atM` along `line`, `offsetM` to the right of it, with the course there. */
function pointAt(line: [number, number][], atM: number, offsetM: number): { lat: number; lng: number; course: number } {
  let from = 0;
  for (let i = 0; i < line.length - 1; i += 1) {
    const [lat0, lng0] = line[i]!;
    const [lat1, lng1] = line[i + 1]!;
    const kx = Math.cos(lat0 * DEG) * M;
    const dx = (lng1 - lng0) * kx;
    const dy = (lat1 - lat0) * M;
    const len = Math.hypot(dx, dy);
    if (len === 0 || (atM >= from + len && i < line.length - 2)) {
      from += len;
      continue;
    }
    const f = (atM - from) / len;
    const x = dx * f + (dy / len) * offsetM;
    const y = dy * f - (dx / len) * offsetM;
    return { lat: lat0 + y / M, lng: lng0 + x / kx, course: normalizeDeg(Math.atan2(dx, dy) / DEG) };
  }
  throw new Error('empty line');
}

async function clientOver(ways: Way[]): Promise<SpeedLimitClient> {
  const db = await createSqlJsDb();
  await migrate(db);
  const api: SpeedLimitApi = {
    getTiles: async (keys): Promise<TileBatchResponse> => ({
      tiles: keys.map((tile) => ({ tile, expiresAt: 1_800_000_000_000, truncated: false, segments: segments(ways) })),
      fallback: null,
    }),
    lookupPoint: async () => ({ limitMph: null, source: 'unknown', matchConfidence: 0, parallelRoads: false, provider: null }),
  };
  return createSpeedLimitClient({ db, api, now: () => 1_700_000_000_000, warmAheadM: [] });
}

/** The sign's number for a row (`limitShownMph` with a good fix), or null for "-". */
const sign = (s: LimitSample | null): number | null => (s !== null && limitShown(s) && s.limitMps !== null ? Math.round(mpsToMph(s.limitMps)) : null);

/** What the matcher alone put on the sign (before the client's fallback): a limit, or null for "-". */
function matcherSign(ways: Way[], lat: number, lng: number, course: number): number | null {
  const tile = decodeTile(tileKey(tileFor(lat, lng)), 1_800_000_000_000, segments(ways), true)!;
  const r = matchLimit(course, candidatesNear([tile], { lat, lng }, 25));
  return r.source !== 'unknown' && !r.parallelRoads && r.matchConfidence >= 0.7 ? r.limitMph : null;
}

/** Every row's sign through the client, one a second, plus what the matcher alone would have shown. */
async function signs(ways: Way[], rows: { lat: number; lng: number; course: number }[], speedMps: number) {
  const client = await clientOver(ways);
  client.startTrip(rows[0]!.lat, rows[0]!.lng, rows[0]!.course);
  await client.settled();
  const out: { now: number | null; before: number | null; sample: LimitSample | null }[] = [];
  for (const r of rows) {
    const sample = client.lookup(r.lat, r.lng, r.course, { gnssValid: true, speedMps });
    await client.settled();
    out.push({ now: sign(sample), before: matcherSign(ways, r.lat, r.lng, r.course), sample });
  }
  return out;
}

describe('real roads that showed "-" with a posted limit', () => {
  it('I-405 past its ramps: 60 on the sign the whole way, sign-only where a ramp runs within 10 m', async () => {
    const mainline = route(I405[0]!, I405[1]!, I405[2]!);
    // A car in the right-hand lane, 3 m right of the carriageway's centre line, one reading a second at 60 mph.
    const rows = await signs(I405, drive(mainline, 26.8, 3), 26.8);
    expect(rows.length).toBeGreaterThan(50);
    const blankBefore = rows.filter((r) => r.before === null).length;
    expect(blankBefore).toBeGreaterThanOrEqual(10); // ~270 m the matcher alone left at "-"
    expect(rows.every((r) => r.now === 60)).toBe(true);
    // The rows the matcher alone left blank are sign-only: shown, never scored.
    for (const r of rows.filter((x) => x.before === null)) {
      expect(r.sample).toMatchObject({ source: 'statutory', matchConfidence: SIGN_ONLY_CONFIDENCE, parallelRoads: false });
      expect(limitActionable(r.sample!)).toBe(false);
    }
    // Where the mainline stands alone it is posted, and scored as before.
    expect(rows.filter((r) => r.before === 60).every((r) => r.sample?.source === 'posted' && limitActionable(r.sample))).toBe(true);
  });

  it('the Lynnwood slip ramp: 45 on Pacific Highway, then the ramp’s own 35 once it leaves, never "-" and never scored on the ramp', async () => {
    const rows = await signs(LYNNWOOD, drive(route(LYNNWOOD[0]!, LYNNWOOD[1]!), 5, 0), 5);
    expect(rows.every((r) => r.now !== null)).toBe(true);
    expect(rows[0]!.now).toBe(45);
    const onRamp = rows.slice(-6);
    expect(onRamp.every((r) => r.before === null && r.now === 35 && !limitActionable(r.sample!))).toBe(true);
  });
});

describe('a turn off a street onto a faster road', () => {
  it('NE 8th St onto the I-405 on-ramp, speeding up from 25 to 60 mph with the fix 2 s late: off the street, its 30 is never acted on, nor kept on the sign past its line', async () => {
    const way = (id: number): Way => NE8.find((w) => w.id === id)!;
    const ways = [way(55481045), way(132147575), way(967566387), way(967566386)];
    const path = route(...ways);
    const turnAtM = length(way(55481045).line);
    // 25 mph along the street; from the ramp's start, 4 m/s² up to 60 mph. Step 0.1 s, a row a second.
    const s: number[] = [0];
    const v: number[] = [11.2];
    while (s[s.length - 1]! < length(path) - 20) {
      let x = s[s.length - 1]!;
      let u = v[v.length - 1]!;
      for (let k = 0; k < 10; k += 1) {
        if (x > turnAtM) u = Math.min(26.8, u + 0.4);
        x += u * 0.1;
      }
      s.push(x);
      v.push(u);
    }
    const client = await clientOver(NE8);
    const start = pointAt(path, 0, 0);
    client.startTrip(start.lat, start.lng, start.course);
    await client.settled();
    const line30 = speedingLine(30);
    const rows: { offStreet: boolean; speedMph: number; sample: LimitSample | null }[] = [];
    for (let i = 2; i < s.length; i += 1) {
      // The fix and its course are where the car was 2 s ago, 1.5 m left of the lane's line; the speed 1 s ago.
      const fix = pointAt(path, s[i - 2]!, -1.5);
      const sample = client.lookup(fix.lat, fix.lng, fix.course, { gnssValid: true, speedMps: v[i - 1]! });
      await client.settled();
      rows.push({ offStreet: s[i]! > turnAtM, speedMph: mpsToMph(v[i - 1]!), sample });
    }
    const off = rows.filter((r) => r.offStreet);
    expect(off.length).toBeGreaterThan(20);
    const at30 = (r: (typeof rows)[number]) => sign(r.sample) === 30;
    expect(off.some((r) => at30(r) && limitActionable(r.sample!) && r.speedMph > line30)).toBe(false);
    // Past the street's line off the street, the sign no longer holds its 30: the ramp's 45 there.
    const fast = off.filter((r) => r.speedMph > line30);
    expect(fast.length).toBeGreaterThan(15);
    expect(fast.every((r) => sign(r.sample) === 45 && !limitActionable(r.sample!))).toBe(true);
  });
});
