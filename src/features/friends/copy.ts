import { formatRating, UNRANKED } from '@/lib/rating';

export const friendsCopy = {
  title: 'Friends',
  add: 'Add friends',
  friends: 'Your friends',
  rating: (r: number | null) => (r === null ? UNRANKED : `Safety Rating ${formatRating(r, true)}`),
  empty: 'No friends yet',
  emptyBody: 'Add friends by username or QR code to compare Safety Ratings.',
  loadError: "Couldn't load your friends.",
  retry: 'Try again',

  addTitle: 'Add friends',
  searchLabel: 'Search by username',
  searchPlaceholder: 'Search usernames',
  searchHint: 'Enter at least 3 letters.',
  noResults: (q: string) => `No usernames start with "${q}".`,
  searchError: "Couldn't search. Try again.",
  myCode: 'Your code',
  myCodeBody: 'Friends who scan this code or open your link can add you without a request.',
  codeError: "Couldn't load your code.",
  share: 'Share your link',
  /** The line that goes with the shared link (`shareLink` adds the link). */
  shareLine: 'Add me as a friend on RoadWise.',
  scan: 'Scan a code',
  noUsername: 'Pick a username first to get your code.',

  scanTitle: 'Scan a code',
  scanBody: "Aim your camera at a friend's RoadWise code.",
  cameraWhy: "Allow camera access to scan a friend's code.",
  allowCamera: 'Allow camera',
  openSettings: 'Open Settings',
  cameraDenied: 'Turn on camera access for RoadWise in Settings to scan codes.',
  notOurs: "That's not a RoadWise friend code.",
  noCamera: "This phone's camera isn't available.",

  /** `/f/<code>`: a friend's invite link. Nothing changes until the driver confirms. */
  invite: {
    loading: 'Loading the invite…',
    invited: (u: string) => `${u} invited you to be friends on RoadWise.`,
    addBody: "You'll be friends right away and can compare Safety Ratings.",
    add: (u: string) => `Add ${u} as a friend`,
    notNow: 'Not now',
    alreadyTitle: (u: string) => `You're already friends with ${u}`,
    alreadyBody: 'Open their profile to see what they share with you.',
    seeProfile: 'See profile',
    failedTitle: "Couldn't open this invite",
    selfTitle: 'This is your invite link',
    selfBody: 'Share it with friends so they can add you without a request.',
    goToFriends: 'Go to Friends',
    retry: 'Try again',
    /** The banner on the new friend's profile. */
    added: (u: string) => `You're now friends with ${u}.`,
  },
} as const;
