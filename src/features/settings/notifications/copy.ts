/** The notification settings' own words. Each switch says what it sends, in either position. */
export const notificationSettingsCopy = {
  title: 'Notifications',
  send: 'Send me',
  /** Turns every switch under "Send me" on or off at once; on only while all of them are on. */
  all: {
    title: 'All notifications',
    on: 'Every notification below is on.',
    some: 'Some notifications are off.',
    off: "RoadWise won't send you any notifications.",
  },
  /** The notifications this phone posts itself: its own switches. */
  driveStarted: {
    title: 'Drive started',
    on: 'When a drive starts recording automatically.',
    off: 'No notification when a drive starts.',
  },
  driveRecaps: {
    title: 'Drive recaps',
    on: 'Your recap when a drive ends.',
    off: 'No recap notifications. Recaps still show in Your drives.',
  },
  areYouDriving: {
    title: 'Are you driving?',
    on: "Asks if you're a passenger when your car isn't connected.",
    off: "RoadWise won't ask if you're a passenger.",
  },
  kinds: {
    weekly_recap: {
      title: 'Weekly and monthly recaps',
      on: 'Your weekly recap on Sundays and your Wrapped each month.',
      off: 'No weekly recap or monthly Wrapped.',
    },
    social: {
      title: 'Friend requests',
      on: 'When someone adds you as a friend.',
      off: 'No friend request alerts. Requests still show in Friends.',
    },
  },
  /** The weather heads-up before the commute: this phone's own switch. */
  commute: {
    title: 'Weather before your commute',
    on: 'A heads-up when bad weather is due before you usually leave.',
    off: 'No weather heads-ups before your commute.',
  },
  quiet: {
    title: 'Quiet hours',
    on: (start: string, end: string) => `Anything sent between ${start} and ${end} waits until ${end}.`,
    off: 'Notifications can arrive at any hour.',
    same: 'Choose different start and end times.',
    starts: 'Starts',
    ends: 'Ends',
    earlier: (what: string) => `${what} earlier`,
    later: (what: string) => `${what} later`,
    zone: (zone: string) => `Times are in ${zone}.`,
  },
  os: {
    denied: "Notifications are off in your phone's settings.",
    openSettings: 'Open Settings',
    undetermined: 'Allow notifications to get these.',
    allow: 'Allow',
  },
  loadError: "Couldn't load your notification settings.",
  saveError: "That didn't save. Try again.",
  retry: 'Try again',
} as const;
