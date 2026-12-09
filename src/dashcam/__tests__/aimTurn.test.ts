/**
 * The aiming picture's quarter-turn, checked against the convention itself rather than numbers:
 * points of the sensor's image are carried through "unmirrored picture at k = the sensor turned
 * counter-clockwise by k x 90 degrees", then the phone's mirror (scaleX -1), then the start angle on
 * screen (clockwise positive, React Native's `rotate`, applied outside the mirror). The first picture
 * at the new orientation, so turned, must look exactly like the last one at the old.
 */
import { AIM_TURN_MS, aimTurnStartDeg, quarterTurns } from '../aimTurn';

type P = [number, number];
/** Screen coordinates: x right, y DOWN (as on a phone). */
/** Turned counter-clockwise as seen on screen by one quarter: the top goes to the left. */
const ccw = ([x, y]: P): P => [y, -x];
const turnCcw = (p: P, k: number): P => {
  let q = p;
  for (let i = 0; i < ((k % 4) + 4) % 4; i++) q = ccw(q);
  return q;
};
/** The phone's mirror. */
const mirror = ([x, y]: P): P => [-x, y];
/** React Native's rotate(deg): clockwise on screen for a positive angle. */
const rotate = ([x, y]: P, deg: number): P => {
  const r = (deg * Math.PI) / 180;
  return [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)];
};
/** What the screen shows of sensor point p at orientation k. */
const shown = (p: P, k: number): P => mirror(turnCcw(p, k));

const close = (a: P, b: P) => {
  expect(a[0]).toBeCloseTo(b[0], 9);
  expect(a[1]).toBeCloseTo(b[1], 9);
};

test('the helpers say what they mean: ccw sends the top to the left, rotate(90) sends the top to the right', () => {
  close(ccw([0, -1]), [-1, 0]);
  close(rotate([0, -1], 90), [1, 0]);
  close(mirror([1, 0]), [-1, 0]);
});

test('k 0 -> 1: unmirrored the content turns counter-clockwise; mirrored on screen it turns clockwise, so the new picture starts at -90 (counter-clockwise) and turns clockwise to 0', () => {
  const top: P = [0, -1];
  // unmirrored: the top of the sensor's image goes to the left
  close(turnCcw(top, 1), [-1, 0]);
  // on screen (mirrored): from the top to the right, a clockwise quarter
  close(shown(top, 0), [0, -1]);
  close(shown(top, 1), [1, 0]);
  expect(aimTurnStartDeg(0, 1)).toBe(-90);
});

test.each([0, 1, 2, 3].flatMap((a) => [0, 1, 2, 3].map((b) => [a, b] as const)))('from %i to %i: the new picture at its start angle looks exactly like the old one', (from, to) => {
  const start = aimTurnStartDeg(from, to);
  for (const p of [[0, -1], [1, 0], [0.3, 0.7], [-0.8, -0.2]] as P[]) close(rotate(shown(p, to), start), shown(p, from));
  // the shortest way round: never more than a half-turn
  expect(Math.abs(start)).toBeLessThanOrEqual(180);
  if (from === to) expect(start).toBe(0);
});

test('quarter-turns: the shortest way, a half-turn as 2', () => {
  expect(quarterTurns(0, 1)).toBe(1);
  expect(quarterTurns(1, 0)).toBe(-1);
  expect(quarterTurns(0, 3)).toBe(-1);
  expect(quarterTurns(3, 0)).toBe(1);
  expect(quarterTurns(1, 3)).toBe(2);
  expect(quarterTurns(2, 2)).toBe(0);
  expect(aimTurnStartDeg(3, 0)).toBe(-90);
  expect(aimTurnStartDeg(0, 3)).toBe(90);
  expect(Math.abs(aimTurnStartDeg(0, 2))).toBe(180);
  expect(AIM_TURN_MS).toBeGreaterThanOrEqual(300);
  expect(AIM_TURN_MS).toBeLessThanOrEqual(400);
});
