import {
  AXIS_WEIGHT,
  CAMERA_DISPUTE_AUTO_PER_WEEK,
  DISPUTE_AUTO_PER_WEEK,
  IDLE_END_S,
  MIN_SCORED_MILES,
  MIN_SCORED_S,
  NOT_DRIVING_PER_MONTH,
  PHONE_PICKUP_MIN_MPH,
  RANKED_MIN_MILES,
  RATING_WINDOW_DAYS,
} from '@scoring';

import { HERO, howItWorks, rules, type DriveNumbers } from '@/content/howScores';

const N: DriveNumbers = { autoMinMph: 15, autoMaxHoldS: 25, autoStepS: 5, autoStepMph: 3, autoInstantMph: 30, waitMin: 5, notDrivingMin: 2 };
const all = (auto: boolean) => [HERO.title, HERO.body, ...howItWorks(auto).flatMap((i) => [i.title, i.body]), ...rules(auto, N).flatMap((s) => [s.title, ...s.lines])];
const section = (auto: boolean, id: string) => rules(auto, N).find((s) => s.id === id)!.lines;

test('no points, streaks, freezes, levels or leagues anywhere; no em dash or exclamation mark', () => {
  for (const auto of [true, false]) {
    for (const line of all(auto)) {
      expect(line).not.toMatch(/\bpoints?\b|\bpts\b|streak|freeze|\blevel\b|league|leaderboard/i);
      expect(line).not.toMatch(/[—!]/);
    }
  }
});

test('the three ideas follow how drives start on this phone', () => {
  expect(howItWorks(true).map((i) => i.title)).toEqual(['Drives record themselves', 'Every drive gets a score', 'Grow your Safety Rating']);
  expect(howItWorks(false)[0]).toMatchObject({ title: 'Start, then drive', body: 'Swipe Start drive before you pull out. RoadWise records until you park.' });
  expect(howItWorks(true)[2]!.body).toBe(`It sums up your last ${RATING_WINDOW_DAYS} days. Go to the Friends tab to see how it compares.`);
  expect(HERO).toEqual({ title: 'Smooth and steady wins', body: 'Every drive gets a score out of 100. Your Safety Rating sums up your last 90 days.' });
});

test('the sections, in order', () => {
  expect(rules(true, N).map((s) => s.id)).toEqual(['drive-score', 'speeding', 'phone', 'rating', 'drives', 'dashpal', 'goals', 'friends', 'mistakes']);
  expect(rules(true, N).find((s) => s.id === 'drives')!.title).toBe('How drives start and end');
  expect(rules(false, N).find((s) => s.id === 'drives')!.title).toBe('Starting a drive');
});

test('every number comes from the rules: the trigger, the wait, the budget and the end', () => {
  expect(section(true, 'drives')).toEqual([
    'Once you’re going over 15 mph, RoadWise starts recording within about 25 s. The drive counts from the moment you set off.',
    `The drive ends when you park and walk away, or after ${IDLE_END_S / 60} min parked.`,
    'Riding along? Select “Not driving?” on the drive screen. It’s there for your first 2 minutes on that screen.',
    'Want to get set before you leave? Swipe Start drive on Home. RoadWise waits up to 5 min for you to get moving.',
  ]);
  const other = rules(true, { autoMinMph: 12, autoMaxHoldS: 40, autoStepS: 4, autoStepMph: 2, autoInstantMph: 32, waitMin: 7, notDrivingMin: 3 });
  expect(other.find((s) => s.id === 'drives')!.lines.join(' ')).toMatch(/over 12 mph, .*about 40 s\..*first 3 minutes.*up to 7 min/);
  expect(section(false, 'drives')[0]).toBe('Swipe Start drive on Home before you pull out. RoadWise waits up to 5 min for you to get moving.');
  expect(section(false, 'drives')[2]).toBe('Riding along? Select “Not driving?” on the drive screen. It’s there for your first 2 minutes on that screen.');
  // Too short: an automatic drive gets no score, a Start-card one is not saved at all.
  expect(section(true, 'drive-score')[5]).toBe(`A drive under ${MIN_SCORED_MILES} mi with under ${MIN_SCORED_S / 60} min of driving doesn’t get a score.`);
  expect(section(false, 'drive-score')[5]).toBe(`RoadWise doesn’t save a drive under ${MIN_SCORED_MILES} mi with under ${MIN_SCORED_S / 60} min of driving.`);
  // How far over the limit the speeding line sits (`speedTolerance`), to the nearest mph; no zones.
  expect(section(true, 'speeding')[0]).toBe(
    'Speeding starts a little over the limit, and a bit further over on faster roads: about 3 mph over at 25 mph and 11 mph over at 65 mph.'
  );
  expect(all(true).join(' ')).not.toMatch(/school|construction|zone/);
  expect(section(true, 'speeding')[1]).toBe(
    'You hear a chime and see “Slow down” when you cross that line. The longer and further over you go, the more it counts.'
  );
  expect(section(true, 'drive-score')[2]).toBe('Speed counts how long you spend over the limit and how far over you go.');
  // Every event counts, weighed by how serious it was and against the whole drive.
  expect(section(true, 'drive-score')[3]).toBe('A more serious event counts more. One event lowers a long drive’s score less than a short one’s.');
  expect(section(true, 'drive-score')[4]).toBe('Drive scores are stricter than your Safety Rating, so every slip shows on the drive where it happened.');
  expect(all(true).join(' ')).not.toMatch(/Ease off within/);
  // Attention is judged per second DashPal watched, not per mile.
  expect(section(true, 'dashpal')[0]).toBe('With a DashPal, eyes off the road and drowsiness count toward Attention.');
  expect(all(true).join(' ')).not.toMatch(/miles it watched/);
  expect(section(true, 'dashpal')[1]).toBe('They count at 10 mph or more. Longer ones, and ones at higher speeds, count more.');
  expect(section(true, 'rating')).toContain(`You get a rating once you’ve driven ${RANKED_MIN_MILES} mi in the last ${RATING_WINDOW_DAYS} days.`);
  expect(section(true, 'mistakes').join(' ')).toContain(`up to ${DISPUTE_AUTO_PER_WEEK} times a week`);
  expect(section(true, 'mistakes').join(' ')).toContain(`“DashPal got it wrong” is accepted right away too, up to ${CAMERA_DISPUTE_AUTO_PER_WEEK} times a week.`);
  expect(section(true, 'mistakes').join(' ')).toContain(`You can use it ${NOT_DRIVING_PER_MONTH} times a month, within a day of the drive.`);
});

test('Phone use: never what is on the screen; its speed from the scoring rules; the same for both kinds of drive', () => {
  expect(section(true, 'phone')).toEqual([
    'RoadWise notices when you lift your phone while driving. It never sees your screen, apps, or messages.',
    `A pickup counts once you’re going ${PHONE_PICKUP_MIN_MPH} mph or more. Longer pickups and pickups at higher speeds count more.`,
    'With the drive screen open, you hear a tone and see “Phone down”. In the background, there’s no sound, but pickups still count.',
  ]);
  expect(section(false, 'phone')).toEqual(section(true, 'phone'));
  expect(rules(true, N).find((s) => s.id === 'phone')).toMatchObject({ title: 'Phone use', icon: 'phone-portrait-outline' });
  // The weights come from AXIS_WEIGHT, heaviest first, against the categories that weigh one; the total is a
  // weighted harmonic mean, so a low score pulls it down more than a high one lifts it.
  expect(AXIS_WEIGHT).toEqual({ speed: 3, phone: 3, attention: 3, braking: 2, acceleration: 1, turning: 1 });
  expect(section(true, 'rating')).toContain(
    'Speed, phone use, and attention count three times as much as starts and turns, and braking counts twice as much. A low score pulls your rating down more than a high score lifts it.'
  );
  // A category with no slips is 100; each slip lowers it, less the more the driver drives.
  expect(section(true, 'rating')).toContain('A category with no slips scores 100. Each slip lowers it, and the more you drive, the less each one counts.');
  expect(all(true).join(' ')).not.toMatch(/typical driver/);
  expect(section(true, 'rating').join(' ')).not.toMatch(/average|double|triple/);
  expect(section(true, 'drive-score')[0]).toMatch(/speed, and phone use/);
  expect(howItWorks(true)[1]!.body).toBe('Gentle stops, smooth starts, easy turns, staying near the limit, and leaving your phone alone all help.');
  expect(section(true, 'mistakes').join(' ')).toContain('“phone was mounted”');
});

test('the sooner warnings in rain, snow, ice and fog, the same for both kinds of drive', () => {
  const line = section(true, 'drive-score').at(-1)!;
  expect(line).toBe('In rain, snow, ice, or fog, “Slow down” and other warnings come sooner. They show the weather’s icon and never change your score.');
  expect(section(false, 'drive-score').at(-1)).toBe(line);
});

test('friends see the rating by default; the rest is private until shared', () => {
  expect(section(true, 'friends')).toEqual([
    'The Friends tab ranks you and your friends by Safety Rating.',
    'Friends always see your Safety Rating, category scores, and distance driven. Your badges, driving stats, and heat map stay private until you share them in Settings › Privacy.',
  ]);
});

test('the three badges, and goals that change no score', () => {
  expect(section(true, 'goals')[1]).toBe('Badges mark milestones like First Drive, Clean 100, Clean 1,000, and Rain or Shine.');
  expect(section(true, 'goals')[0]).toMatch(/never change your scores/);
});
