/**
 * "How scores work": the three ideas Home and the screen show, and the full rules in plain words.
 * Every number is read from a constant (the scoring package, or the drive rules the screen hands
 * in), so the page can't drift from what the app and the server actually do.
 */
import type { Ionicons } from '@expo/vector-icons';

import { hudCopy } from '@/features/drive/hudCopy';
import {
  AXIS_WEIGHT,
  CAMERA_DISPUTE_AUTO_PER_WEEK,
  DASHCAM_MIN_MPH,
  DISPUTE_AUTO_PER_WEEK,
  IDLE_END_S,
  MIN_SCORED_MILES,
  MIN_SCORED_S,
  NOT_DRIVING_PER_MONTH,
  PHONE_PICKUP_MIN_MPH,
  PHONE_PICKUP_WEIGHT_S,
  PHONE_PUTDOWN_QUIET_S,
  RANKED_MIN_MILES,
  RATING_WINDOW_DAYS,
  SPEED_FACTOR,
  speedTolerance,
  type AxisKey,
} from '@scoring';
import { SIGHT_CAPS_MPH, SPEED_FACTOR_PCT } from '@/core/road';

/** The driving screen's own words for its "Not driving?" link, quoted wherever the rules name it. */
const ND = hudCopy.notDriving;

export type IconName = keyof typeof Ionicons.glyphMap;

export interface HowItem {
  icon: IconName;
  title: string;
  body: string;
}

export interface RuleSection {
  id: string;
  title: string;
  icon: IconName;
  lines: string[];
}

/** The drive rules the rules quote that live outside the scoring package (the screen reads them from the drive code). */
export interface DriveNumbers {
  /** Only over this speed (mph) does a drive start on its own… */
  autoMinMph: number;
  /** …after holding it this long (s) just over it… */
  autoMaxHoldS: number;
  /** …this much less (s)… */
  autoStepS: number;
  /** …for every this much faster (mph)… */
  autoStepMph: number;
  /** …and right away from this speed (mph). */
  autoInstantMph: number;
  /** How long a Start drive waits for the car to move, min. */
  waitMin: number;
  /** How long "Not driving?" lasts on the drive screen, min. */
  notDrivingMin: number;
}

const IDLE_MIN = Math.round(IDLE_END_S / 60);

/** How far over a limit (mph) the speeding line sits, to the nearest mph: 3 at 25, 5 at 35, 11 at 65, 12 at 70. */
const overAt = (limitMph: number): number => Math.round(speedTolerance(limitMph));

/**
 * The sooner warnings in rain, snow, ice and fog: the share of the posted limit "Slow down" warns at
 * for each grip (`SPEED_FACTOR_PCT`) and the span of the visibility caps (`SIGHT_CAPS_MPH`). They
 * never change the score.
 */
function weatherLine(): string {
  const f = SPEED_FACTOR_PCT;
  const caps = SIGHT_CAPS_MPH;
  return (
    `In rain, snow, ice, or fog, RoadWise warns you sooner, because the car needs more room to stop. “${hudCopy.alert.speeding}” comes as if the limit were ${f.wet}% of the posted one on a wet road, ${f.water}% in heavy rain, ${f.snow}% on snow, and ${f.ice}% on ice. In fog, it comes at ${Math.max(...caps)} mph down to ${Math.min(...caps)} mph, lower the less you can see. ` +
    'Hard brake, start, and turn warnings come at a lighter touch on a wet road, and lighter still on snow or ice. These warnings show the weather’s icon and color, and they never change your score. The weather comes from a forecast model for where you are.'
  );
}

/** Each category as a sentence names it. */
const AXIS_WORD: Record<AxisKey, string> = {
  acceleration: 'starts',
  braking: 'braking',
  turning: 'turns',
  attention: 'attention',
  phone: 'phone use',
  speed: 'speed',
};
/** The order a sentence names the categories in: the weightiest first, as `AXIS_WEIGHT` lists them. */
const SAY_ORDER: readonly AxisKey[] = ['speed', 'phone', 'attention', 'braking', 'acceleration', 'turning'];
const TIMES: Record<number, string> = { 2: 'twice', 3: 'three times' };

/** "speed, phone use, and attention": a list in plain words, with the serial comma from three on. */
const listOf = (names: string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')}${names.length > 2 ? ',' : ''} and ${names[names.length - 1]}` : names[0]!;

/**
 * "Speed, phone use, and attention count three times as much as starts and turns, and braking counts
 * twice as much.": the categories that weigh more than one, heaviest first, against those that weigh
 * one, all from `AXIS_WEIGHT`.
 */
function heavierLine(): string {
  const groups = new Map<number, string[]>();
  for (const a of SAY_ORDER) groups.set(AXIS_WEIGHT[a], [...(groups.get(AXIS_WEIGHT[a]) ?? []), AXIS_WORD[a]]);
  const base = groups.get(1) ?? [];
  const heavier = [...groups].filter(([w]) => w > 1).sort(([a], [b]) => b - a);
  if (heavier.length === 0) return '';
  const parts = heavier.map(([w, names], i) => {
    const verb = names.length > 1 ? 'count' : 'counts';
    const than = i === 0 && base.length > 0 ? ` as ${listOf(base)}` : '';
    return `${listOf(names)} ${verb} ${TIMES[w] ?? `${w} times`} as much${than}`;
  });
  const line = parts.length > 1 ? `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}` : parts[0]!;
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}.`;
}

/** The three ideas: Home's How it works card and the top of How scores work. */
export const howItWorks = (autoDrives: boolean): HowItem[] => [
  autoDrives
    ? { icon: 'car-sport-outline', title: 'Drives record themselves', body: `Once you’re on the road, RoadWise starts recording. Riding along? Select “${ND}”.` }
    : { icon: 'car-sport-outline', title: 'Start, then drive', body: 'Swipe Start drive before you pull out. RoadWise records until you park.' },
  { icon: 'speedometer-outline', title: 'Every drive gets a score', body: 'Gentle stops, smooth starts, easy turns, staying near the limit, and leaving your phone alone all help.' },
  {
    icon: 'shield-checkmark-outline',
    title: 'Grow your Safety Rating',
    body: `It sums up your last ${RATING_WINDOW_DAYS} days. Go to the Friends tab to see how it compares.`,
  },
];

export const HERO = {
  title: 'Smooth and steady wins',
  body: `Every drive gets a score out of 100. Your Safety Rating sums up your last ${RATING_WINDOW_DAYS} days.`,
} as const;

/** Every rule, in plain words, worded for how drives start on this phone. */
export const rules = (autoDrives: boolean, n: DriveNumbers): RuleSection[] => [
  {
    id: 'drive-score',
    title: 'Your drive score',
    icon: 'speedometer-outline',
    lines: [
      'Every drive gets a score from 0 to 100 for braking, starts, turns, speed, and phone use, plus attention when DashPal rides along. A drive with no events scores 100.',
      'RoadWise measures each one against your chances: hard brakes against the times you slowed down, hard starts against the times you sped up, and sharp turns against the real turns you made. A busy city drive doesn’t score lower just for having more stops.',
      'Speed counts how much of your driving time with a known limit you spent over it, and how far over you went for that road.',
      'Every event counts, and a more serious one counts more. That includes a harder brake, start, or turn, a longer or faster stretch over the limit, and a pickup that’s longer or at a higher speed. RoadWise weighs most events against the whole drive, so one hard brake lowers a long drive’s score less than a short one’s. A pickup costs the same however long the drive is.',
      autoDrives
        ? `A drive under ${MIN_SCORED_MILES} mi with under ${MIN_SCORED_S / 60} min of driving gets no score. If you started it with Start drive, RoadWise doesn’t save it at all.`
        : `RoadWise doesn’t save a drive under ${MIN_SCORED_MILES} mi with under ${MIN_SCORED_S / 60} min of driving.`,
      'The score’s color and icon also weigh the drive’s length, so a short perfect drive gets a modest one and a long smooth drive gets the top one.',
      weatherLine(),
    ],
  },
  {
    id: 'speeding',
    title: 'Speeding',
    icon: 'speedometer-outline',
    lines: [
      `Speeding starts a little over the posted limit, and a little further over on faster roads: about ${overAt(25)} mph over at 25 mph, ${overAt(35)} at 35, ${overAt(45)} at 45, ${overAt(55)} at 55, ${overAt(65)} at 65, and ${overAt(70)} at 70.`,
      `You hear a chime and see “${hudCopy.alert.speeding}” when you cross that line. Every second over it counts, and it counts more the further over you are. The same amount over counts more on a slow street than on a highway.`,
      'If RoadWise doesn’t know the limit, nothing counts as speeding.',
    ],
  },
  {
    id: 'phone',
    title: 'Phone use',
    icon: 'phone-portrait-outline',
    lines: [
      'RoadWise notices when you pick up your phone while driving, from how your phone moves. It never sees what’s on your screen, your apps, or your messages.',
      `A pickup counts once the car is going ${PHONE_PICKUP_MIN_MPH} mph or more. If you pick it up at a red light and put it down before you pull away, it doesn’t count.`,
      `Every second it stays in your hand while you’re moving adds to it. If you put it down and pick it up again within ${PHONE_PUTDOWN_QUIET_S} s, it’s still one pickup.`,
      `Each pickup weighs ${PHONE_PICKUP_WEIGHT_S} s plus its time in hand, and more the faster you were going (twice as much at ${2 * SPEED_FACTOR.refMph} mph as at ${SPEED_FACTOR.refMph}). On a drive, each pickup costs the same however long the drive is. Your Safety Rating weighs pickups against your time at driving speed, so it stays fair however much you drive.`,
      `With the drive screen open, you hear a tone and see “${hudCopy.alert.phone_pickup}”. With RoadWise in the background, you don’t hear a sound, but the pickup is still recorded and counts.`,
    ],
  },
  {
    id: 'rating',
    title: 'Safety Rating',
    icon: 'shield-checkmark-outline',
    lines: [
      `Your Safety Rating rolls your last ${RATING_WINDOW_DAYS} days of drives into one score from 0 to 100.`,
      'Recent weeks count more, so better habits show up quickly and an old rough day fades.',
      ['It combines your braking, starts, turns, speed, and phone use scores, plus attention with DashPal.', heavierLine(), 'A low score pulls your rating down more than a high score lifts it.']
        .filter(Boolean)
        .join(' '),
      'New drivers start from a typical driver’s score, so one rough drive early on won’t sink you.',
      'It’s fair to city and highway drivers alike, because RoadWise judges each part against your chances, not your miles.',
      `You get a rating once you’ve driven ${RANKED_MIN_MILES} mi in the last ${RATING_WINDOW_DAYS} days.`,
      'The time of day and how far you drive don’t change it.',
    ],
  },
  autoDrives
    ? {
        id: 'drives',
        title: 'How drives start and end',
        icon: 'car-sport-outline',
        lines: [
          `Once you’re over ${n.autoMinMph} mph, RoadWise starts recording after about ${n.autoMaxHoldS} s, ${n.autoStepS} s sooner for every ${n.autoStepMph} mph faster, and right away from ${n.autoInstantMph} mph. Short stops in traffic don’t reset it, and the drive counts from the moment you set off.`,
          `The drive ends when you park and walk away, or after ${IDLE_MIN} min parked.`,
          `Riding along? Open RoadWise and select “${ND}” on the drive screen. It appears once the car reaches driving speed and stays for your first ${n.notDrivingMin} minutes on that screen.`,
          `Want to get set before you leave? Swipe Start drive on Home. RoadWise waits up to ${n.waitMin} min for you to get moving.`,
        ],
      }
    : {
        id: 'drives',
        title: 'Starting a drive',
        icon: 'car-sport-outline',
        lines: [
          `Swipe Start drive on Home before you pull out. RoadWise waits up to ${n.waitMin} min for you to get moving.`,
          `It records until you swipe End drive, park and walk away, or stay parked for ${IDLE_MIN} min.`,
          `Riding along? Select “${ND}” on the drive screen. It appears once the car reaches driving speed and stays for your first ${n.notDrivingMin} minutes on that screen.`,
        ],
      },
  {
    id: 'dashpal',
    title: 'DashPal dashcam',
    icon: 'videocam-outline',
    lines: [
      'With a DashPal, eyes off the road and drowsiness count toward Attention, but only for the time it watched.',
      `They count only at ${DASHCAM_MIN_MPH} mph or more with good GPS. Each one counts more the faster you were going and the longer it lasted.`,
      'DashPal may sound an alarm at lower speeds, even when you’re stopped. Those alarms don’t count.',
      'Without a DashPal, your rating leaves out Attention and comes from the other categories.',
    ],
  },
  {
    id: 'goals',
    title: 'Weekly goals and badges',
    icon: 'ribbon-outline',
    lines: [
      'Each week brings three goals: no speeding, smooth driving, and clean drives. They’re just for fun and never change your scores.',
      'Badges mark milestones like First Drive, Clean 100, Clean 1,000, and Rain or Shine.',
    ],
  },
  {
    id: 'friends',
    title: 'Friends',
    icon: 'people-outline',
    lines: [
      'The Friends tab ranks you and your friends by Safety Rating.',
      'Friends see your Safety Rating. Your category scores, badges, driving stats, and heat map stay private until you share them in Settings › Privacy.',
    ],
  },
  {
    id: 'mistakes',
    title: 'If RoadWise got it wrong',
    icon: 'flag-outline',
    lines: [
      'Every event on a drive has a Report link.',
      `“Braked for a hazard”, “wrong speed limit”, and “phone was mounted” are accepted right away, up to ${DISPUTE_AUTO_PER_WEEK} times a week.`,
      `“DashPal got it wrong” is accepted right away too, up to ${CAMERA_DISPUTE_AUTO_PER_WEEK} times a week, on top of those.`,
      `If someone else drove, “Wasn’t driving” takes the whole drive off. It works ${NOT_DRIVING_PER_MONTH} times a month, within a day of the drive, as long as “${ND}” hadn’t run out on that drive.`,
      'Recorded drives can’t be deleted, so nobody can hide a rough drive.',
    ],
  },
];
