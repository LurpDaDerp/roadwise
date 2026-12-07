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
  RANKED_MIN_MILES,
  RATING_WINDOW_DAYS,
  speedTolerance,
  type AxisKey,
} from '@scoring';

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

/** The sooner warnings in rain, snow, ice and fog. They never change the score. */
const weatherLine = (): string =>
  `In rain, snow, ice, or fog, “${hudCopy.alert.speeding}” and other warnings come sooner. They show the weather’s icon and never change your score.`;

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
      'Hard brakes, starts, and turns count against how often you slow down, speed up, and turn, so a busy city drive doesn’t score lower just for having more stops.',
      'Speed counts how long you spend over the limit and how far over you go.',
      'A more serious event counts more. One event lowers a long drive’s score less than a short one’s.',
      'Drive scores are stricter than your Safety Rating, so every slip shows on the drive where it happened.',
      autoDrives
        ? `A drive under ${MIN_SCORED_MILES} mi with under ${MIN_SCORED_S / 60} min of driving doesn’t get a score.`
        : `RoadWise doesn’t save a drive under ${MIN_SCORED_MILES} mi with under ${MIN_SCORED_S / 60} min of driving.`,
      'Long, smooth drives earn the top color and icon. Short ones earn a more modest one.',
      weatherLine(),
    ],
  },
  {
    id: 'speeding',
    title: 'Speeding',
    icon: 'speedometer-outline',
    lines: [
      `Speeding starts a little over the limit, and a bit further over on faster roads: about ${overAt(25)} mph over at 25 mph and ${overAt(65)} mph over at 65 mph.`,
      `You hear a chime and see “${hudCopy.alert.speeding}” when you cross that line. The longer and further over you go, the more it counts.`,
      'If RoadWise doesn’t know the limit, nothing counts as speeding.',
    ],
  },
  {
    id: 'phone',
    title: 'Phone use',
    icon: 'phone-portrait-outline',
    lines: [
      'RoadWise notices when you lift your phone while driving. It never sees your screen, apps, or messages.',
      `A pickup counts once you’re going ${PHONE_PICKUP_MIN_MPH} mph or more. Longer pickups and pickups at higher speeds count more.`,
      `With the drive screen open, you hear a tone and see “${hudCopy.alert.phone_pickup}”. In the background, there’s no sound, but pickups still count.`,
    ],
  },
  {
    id: 'rating',
    title: 'Safety Rating',
    icon: 'shield-checkmark-outline',
    lines: [
      `Your Safety Rating rolls your last ${RATING_WINDOW_DAYS} days of drives into one score from 0 to 100. Recent drives count more.`,
      [heavierLine(), 'A low score pulls your rating down more than a high score lifts it.'].filter(Boolean).join(' '),
      'A category with no slips scores 100. Each slip lowers it, and the more you drive, the less each one counts.',
      `You get a rating once you’ve driven ${RANKED_MIN_MILES} mi in the last ${RATING_WINDOW_DAYS} days.`,
    ],
  },
  autoDrives
    ? {
        id: 'drives',
        title: 'How drives start and end',
        icon: 'car-sport-outline',
        lines: [
          `Once you’re going over ${n.autoMinMph} mph, RoadWise starts recording within about ${n.autoMaxHoldS} s. The drive counts from the moment you set off.`,
          `The drive ends when you park and walk away, or after ${IDLE_MIN} min parked.`,
          `Riding along? Select “${ND}” on the drive screen. It’s there for your first ${n.notDrivingMin} minutes on that screen.`,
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
          `Riding along? Select “${ND}” on the drive screen. It’s there for your first ${n.notDrivingMin} minutes on that screen.`,
        ],
      },
  {
    id: 'dashpal',
    title: 'DashPal dashcam',
    icon: 'videocam-outline',
    lines: [
      'With a DashPal, eyes off the road and drowsiness count toward Attention.',
      `They count at ${DASHCAM_MIN_MPH} mph or more. Longer ones, and ones at higher speeds, count more.`,
      'Alarms at lower speeds or while you’re stopped don’t count.',
      'Without a DashPal, your rating leaves out Attention.',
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
      'Friends always see your Safety Rating, category scores, and distance driven. Your badges, driving stats, and heat map stay private until you share them in Settings › Privacy.',
    ],
  },
  {
    id: 'mistakes',
    title: 'If RoadWise got it wrong',
    icon: 'flag-outline',
    lines: [
      'Every event on a drive has a Report link.',
      `“Braked for a hazard”, “wrong speed limit”, and “phone was mounted” are accepted right away, up to ${DISPUTE_AUTO_PER_WEEK} times a week.`,
      `“DashPal got it wrong” is accepted right away too, up to ${CAMERA_DISPUTE_AUTO_PER_WEEK} times a week.`,
      `If someone else drove, “Wasn’t driving” removes the whole drive. You can use it ${NOT_DRIVING_PER_MONTH} times a month, within a day of the drive.`,
      'Recorded drives can’t be deleted.',
    ],
  },
];
