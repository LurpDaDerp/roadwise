import { RANKED_MIN_MILES } from '@scoring';

import { formatDistance, type Units } from '@/lib/units';

/** Every string on the Friends tab. Plain, short, second person, no guilt. */
export const leaguesCopy = {
  title: 'Friends',
  add: 'Add friends',
  loadFailed: {
    title: "Couldn't load your friends",
    body: 'Check your connection and try again.',
    retry: 'Try again',
  },
  refreshFailed: "Couldn't refresh. This might be out of date.",
  you: 'You',
  /** Friend requests waiting on someone, at the top of the tab. */
  pending: {
    title: 'Pending',
    incoming: 'Wants to be friends',
    outgoing: 'Request sent',
    accept: 'Accept',
    decline: 'Decline',
    cancel: 'Cancel',
    acceptHint: (u: string) => `Adds ${u} as a friend`,
    declineHint: (u: string) => `Declines ${u}'s request`,
    cancelHint: (u: string) => `Cancels your request to ${u}`,
  },
  friends: {
    /** "128 mi in 90 days". */
    miles: (dist: string) => `${dist} in 90 days`,
    /** "4 of 10 mi to a rating". */
    toRating: (progress: string) => `${progress} to a rating`,
    /** "1,240 mi total". */
    total: (dist: string) => `${dist} total`,
    /** "Braking 88": one category score. */
    score: (label: string, score: number) => `${label} ${score}`,
    noRatingSpoken: 'No rating yet',
    caption: 'Ranked by Safety Rating, last 90 days',
    unratedNote: (u: Units) => `Drivers get a Safety Rating after ${formatDistance(RANKED_MIN_MILES, u, { digits: 0 })} in 90 days.`,
    emptyTitle: 'Bring your crew',
    emptyBody: 'Add friends to see how your Safety Ratings compare.',
    emptyAction: 'Add friends',
  },
} as const;
