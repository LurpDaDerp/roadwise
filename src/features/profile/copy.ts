/** The Profile tab, public profile, achievements and heat map privacy words. Usernames only, ever. */
export const profileCopy = {
  tab: 'Profile',
  rating: 'Safety Rating',
  noRating: 'No rating yet',
  /** "4 of 10 mi to your rating". */
  toRating: (progress: string) => `${progress} to your rating`,
  trend: {
    label: 'This week',
    spoken: (word: string) => `${word} this week`,
  },
  totals: { drives: 'Drives', distance: 'Distance', time: 'On the road' },
  categories: {
    title: 'Categories',
    noScore: '—',
    spoken: (label: string, score: number | null) => (score === null ? `${label}, no score yet` : `${label} ${score}`),
  },
  loadError: "Couldn't load your profile.",
  retry: 'Try again',

  achievements: {
    title: 'Achievements',
    seeAll: 'See all',
    count: (got: number, total: number) => `${got} of ${total}`,
    unlocked: 'Unlocked',
    locked: 'Locked',
  },

  rows: {
    permit: { title: 'Log driving hours', subtitle: 'Your permit practice log' },
    friends: { title: 'Friends', subtitle: 'All your friends' },
    wrapped: { title: 'Wrapped', subtitle: 'Your monthly recaps' },
    heatmap: { title: 'Heat map', subtitle: 'Who can see your routes' },
    how: { title: 'How scores work', subtitle: 'Drive scores and your Safety Rating' },
    settings: { title: 'Settings', subtitle: 'Privacy, alerts, and notifications' },
    account: { title: 'Account', subtitle: 'Sign out, export, or delete' },
    blocked: { title: 'Blocked users', subtitle: 'See and unblock' },
  },

  heatmap: {
    title: 'Heat map',
    intro: 'To see the roads you drive most, go to All trips in Analytics.',
    visibility: 'Who can see it',
    visibilityHint: 'Choose Friends to show it on your profile.',
    zones: 'Privacy zones',
    zonesSubtitle: 'Hide routes near home or school',
    /** A zone trims a drive when it ends, before it uploads, so drives uploaded before it was added keep those routes. */
    privacy: 'It always hides the first and last quarter mile of each drive and routes inside your privacy zones.',
    noMap: "Maps aren't available in this build.",
  },

  achievementHints: {
    first_drive: 'Finish a drive of half a mile or more.',
    clean_100: 'Drive 100 miles with no events.',
    clean_500: 'Drive 500 miles with no events.',
    clean_1000: 'Drive 1,000 miles with no events.',
    perfect_week: 'Take 3 or more drives in one week, all with no events.',
    rain_or_shine: 'Finish a drive with no events in rain or snow.',
    better_speed: 'Get your Speed score 10 higher than it was 30 days ago.',
    better_braking: 'Get your Braking score 10 higher than it was 30 days ago.',
    better_acceleration: 'Get your Acceleration score 10 higher than it was 30 days ago.',
    better_turning: 'Get your Turning score 10 higher than it was 30 days ago.',
    better_phone: 'Get your Phone use score 10 higher than it was 30 days ago.',
    better_attention: 'Get your Attention score 10 higher than it was 30 days ago.',
    spot_cleared: 'Drive clean through a spot to watch until it clears.',
  },

  public: {
    notFound: 'Driver not found',
    notFoundBody: 'Check the username and try again.',
    addFriend: 'Add friend',
    requested: 'Requested',
    /** An incoming request: answered on the Friends tab. */
    respond: 'Respond in Friends',
    friends: 'Friends',
    cancelTitle: (u: string) => `Cancel your request to ${u}?`,
    cancelRequest: 'Cancel request',
    removeTitle: (u: string) => `Remove ${u} as a friend?`,
    removeBody: "You won't see each other on the Friends tab.",
    remove: 'Remove friend',
    keep: 'Keep',
    more: 'More options',
    report: 'Report',
    block: 'Block',
    blockTitle: (u: string) => `Block ${u}?`,
    /** The blocked list is a row on the Profile tab (Settings has none). */
    blockBody: "They can't find or add you. To unblock them, go to Profile › Blocked users.",
    cancel: 'Cancel',
    stats: 'Last 30 days',
    statsEmpty: 'No drives in the last 30 days.',
    reportTitle: (u: string) => `Report ${u}`,
    reportIntro: 'What’s wrong? They won’t know you reported them.',
    reportReasons: {
      inappropriate_name: 'Inappropriate username',
      harassment: 'Harassment or bullying',
      cheating: 'Cheating',
      impersonation: 'Pretending to be someone else',
      other: 'Something else',
    },
    reported: "Thanks. RoadWise will look into it.",
  },
} as const;
