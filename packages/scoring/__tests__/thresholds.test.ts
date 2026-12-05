import * as barrel from '../src';
import {
  ACHIEVEMENTS,
  CAMERA_DISPUTE_AUTO_PER_WEEK,
  DASHCAM_MIN_COVERAGE,
  DASHCAM_MIN_MOVING_S,
  DASHCAM_MIN_MPH,
  DISPUTE_AUTO_PER_WEEK,
  END_CRAWL_MPH,
  END_NATIVE_SLACK_S,
  END_NATIVE_WALK_SLACK_S,
  HARD_ACCEL_G,
  HARD_BRAKE_G,
  HARD_CORNER_G,
  IDLE_END_S,
  IMPROVEMENT_DAYS,
  IMPROVEMENT_POINTS,
  MERGE_GAP_S,
  MERGE_RADIUS_M,
  MIN_SCORED_MILES,
  MIN_SCORED_S,
  MOVING_MIN_MPH,
  NO_EVENTS_FIRST_S,
  NOT_DRIVING_PER_MONTH,
  NOT_DRIVING_WINDOW_S,
  PHONE_LIFT_CAR_G,
  PHONE_LIFT_HARD_M,
  PHONE_LIFT_MIN_M,
  PHONE_LIFT_OUT_M,
  PHONE_LIFT_PEAK_MPS,
  PHONE_LIFT_RETURN,
  PHONE_LIFT_S,
  PHONE_LIFT_STRAIGHT,
  PHONE_LIFT_UP_M,
  PHONE_LIFT_VIEW_TILT_DEG,
  PHONE_PICKUP_MIN_MPH,
  PHONE_PICKUP_MIN_ROWS,
  PHONE_PUTDOWN_QUIET_S,
  PHONE_SETTLE_S,
  PHONE_SEVERE_S,
  PHONE_STILL_STEP_DEG,
  PHONE_TILT_MIN_DEG,
  PHONE_VIEW_ROLL_MAX_DEG,
  PHONE_VIEW_TILT_DEG,
  TRIM_ENDS_M,
  WALK_END_S,
  WALK_STAND_MIN_S,
} from '../src/thresholds';

test('the 13 achievements, each with its title and description', () => {
  expect(ACHIEVEMENTS).toEqual([
    { id: 'first_drive', title: 'First Drive', description: 'Complete a scored drive.' },
    { id: 'clean_100', title: 'Clean 100', description: 'Drive 100 clean miles.' },
    { id: 'clean_500', title: 'Clean 500', description: 'Drive 500 clean miles.' },
    { id: 'clean_1000', title: 'Clean 1,000', description: 'Drive 1,000 clean miles.' },
    { id: 'perfect_week', title: 'Perfect Week', description: 'Take 3 or more drives in a week, all with zero events.' },
    { id: 'rain_or_shine', title: 'Rain or Shine', description: 'Finish a clean drive in rain or snow.' },
    { id: 'better_speed', title: 'Easing Off', description: 'Raise your Speed score by 10 in 30 days.' },
    { id: 'better_braking', title: 'Softer Stops', description: 'Raise your Braking score by 10 in 30 days.' },
    { id: 'better_acceleration', title: 'Gentle Starts', description: 'Raise your Acceleration score by 10 in 30 days.' },
    { id: 'better_turning', title: 'Smooth Turns', description: 'Raise your Turning score by 10 in 30 days.' },
    { id: 'better_phone', title: 'Hands on the Wheel', description: 'Raise your Phone use score by 10 in 30 days.' },
    { id: 'better_attention', title: 'Eyes Ahead', description: 'Raise your Attention score by 10 in 30 days.' },
    { id: 'spot_cleared', title: 'Spot Cleared', description: 'Clear a spot to watch.' },
  ]);
  expect(new Set(ACHIEVEMENTS.map((a) => a.id)).size).toBe(ACHIEVEMENTS.length);
  expect([IMPROVEMENT_POINTS, IMPROVEMENT_DAYS]).toEqual([10, 30]);
});

test('detection thresholds match the spec', () => {
  expect(HARD_BRAKE_G).toEqual({ minor: 0.36, severe: 0.55 });
  expect(HARD_ACCEL_G).toEqual({ minor: 0.4, severe: 0.6 });
  expect(HARD_CORNER_G).toEqual({ minor: 0.48, severe: 0.7 });
  expect(NO_EVENTS_FIRST_S).toBe(30);
  expect(MOVING_MIN_MPH).toBe(5);
  expect(MIN_SCORED_MILES).toBe(0.5);
  expect(MIN_SCORED_S).toBe(120);
});

test('phone use: a pickup at driving speed, put down after 10 quiet seconds, severe past 15 s in hand', () => {
  expect([PHONE_STILL_STEP_DEG, PHONE_SETTLE_S, PHONE_TILT_MIN_DEG]).toEqual([3, 10, 30]);
  expect(PHONE_VIEW_TILT_DEG).toEqual({ min: 15, max: 80 });
  expect(PHONE_VIEW_ROLL_MAX_DEG).toBe(120);
  expect(PHONE_PICKUP_MIN_MPH).toBe(10);
  expect(PHONE_PICKUP_MIN_ROWS).toBe(3);
  expect(PHONE_PUTDOWN_QUIET_S).toBe(10);
  expect(PHONE_SEVERE_S).toBe(15);
  expect(barrel.PHONE_PICKUP_MIN_MPH).toBe(PHONE_PICKUP_MIN_MPH);
});

test('phone lifts: the tight lines over the native stage, the lifted pose upright included', () => {
  expect([PHONE_LIFT_MIN_M, PHONE_LIFT_UP_M, PHONE_LIFT_OUT_M, PHONE_LIFT_HARD_M]).toEqual([0.12, 0.08, 0.15, 0.25]);
  expect(PHONE_LIFT_S).toEqual({ min: 0.3, max: 1.5 });
  expect([PHONE_LIFT_PEAK_MPS, PHONE_LIFT_STRAIGHT, PHONE_LIFT_RETURN, PHONE_LIFT_CAR_G]).toEqual([0.2, 0.6, 0.5, 0.15]);
  expect(PHONE_LIFT_VIEW_TILT_DEG).toEqual({ min: 15, max: 90 });
  // The lifted pose only widens the tilt path's pose, and the lift-out sits above a lift second.
  expect(PHONE_LIFT_VIEW_TILT_DEG.min).toBe(PHONE_VIEW_TILT_DEG.min);
  expect(PHONE_LIFT_VIEW_TILT_DEG.max).toBeGreaterThan(PHONE_VIEW_TILT_DEG.max);
  expect(PHONE_LIFT_OUT_M).toBeGreaterThan(PHONE_LIFT_MIN_M);
  expect(PHONE_LIFT_HARD_M).toBeGreaterThan(PHONE_LIFT_OUT_M);
  expect(barrel.PHONE_LIFT_OUT_M).toBe(PHONE_LIFT_OUT_M);
});

test('the end, merge and privacy-trim rules', () => {
  expect(IDLE_END_S).toBe(300);
  expect(END_CRAWL_MPH).toBe(3);
  expect(END_NATIVE_SLACK_S).toBe(60);
  expect(WALK_END_S).toBe(10);
  expect(WALK_STAND_MIN_S).toBe(3);
  expect(END_NATIVE_WALK_SLACK_S).toBe(10);
  expect(MERGE_GAP_S).toBe(300);
  expect(MERGE_RADIUS_M).toBe(150);
  expect(TRIM_ENDS_M).toBe(402);
});

test('"Wasn\'t driving": 2 a month, until a day after the end', () => {
  expect(NOT_DRIVING_PER_MONTH).toBe(2);
  expect(NOT_DRIVING_WINDOW_S).toBe(86_400);
});

test('the DashPal rules match the plan', () => {
  expect([DASHCAM_MIN_MPH, DASHCAM_MIN_MOVING_S, DASHCAM_MIN_COVERAGE]).toEqual([10, 60, 0.8]);
  expect([CAMERA_DISPUTE_AUTO_PER_WEEK, DISPUTE_AUTO_PER_WEEK]).toEqual([3, 3]);
});

test('the barrel re-exports the constants, and none of the removed ones', () => {
  expect(barrel.ACHIEVEMENTS).toBe(ACHIEVEMENTS);
  expect(barrel.MERGE_RADIUS_M).toBe(MERGE_RADIUS_M);
  const names = Object.keys(barrel);
  for (const gone of [
    'PHONE_MIN_MPH',
    'MERGE_DIST_M',
    'CHALLENGE_REWARD_POINTS',
    'MAX_FREEZES',
    'DASHCAM_PHONE_OVERLAP_S',
    'SPEEDING_MIN_S',
    'SPEEDING_GRACE_S',
    'DASHCAM_DROWSY_GAP_S',
    'DASHCAM_EYES_OFF_GAP_S',
    'LEAGUE_TIERS',
  ]) {
    expect(names).not.toContain(gone);
  }
});
