// The aiming picture's quarter-turn when DashPal turns it (the VIEW header's orientation, `view.ts`).
// Pure: the angle maths only; `AimView` animates it.
//
// The convention (firmware): the picture at orientation k, unmirrored, is the sensor's image turned
// COUNTER-clockwise by k x 90 degrees, so a change from k0 to k1 turns the content counter-clockwise
// by (k1 - k0) x 90 degrees, unmirrored. The phone shows the picture as a mirror (scaleX -1), which
// reverses the sense: on screen the new content is the old turned CLOCKWISE by (k1 - k0) x 90 degrees.
// So the new picture starts turned the other way, counter-clockwise on screen by that much, looking
// exactly as the old one did, and turns to upright (0).

/**
 * The turn's length (at once under Reduce Motion), eased in and out: short, so the picture is upright
 * about as soon as DashPal turns it (DashPal turns it within a few frames of seeing the face turned).
 */
export const AIM_TURN_MS = 200;

export type QuarterTurn = -1 | 0 | 1 | 2;

/** The quarter-turns from orientation `from` to `to` the shortest way round: -1, 0, 1, or 2 (a half-turn). */
export function quarterTurns(from: number, to: number): QuarterTurn {
  const d = ((((to - from) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  return d === 3 ? -1 : d;
}

/**
 * Where the first picture at `to` starts, in screen degrees, clockwise positive (React Native's
 * `rotate`), applied outside the picture's mirror, so that it looks exactly like the picture at
 * `from` did; it then turns to 0. Between -180 and 90.
 */
export function aimTurnStartDeg(from: number, to: number): number {
  const q = quarterTurns(from, to);
  return q === 0 ? 0 : -90 * q;
}
