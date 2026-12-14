// "Where did I park?": Home's card and the map back to the car (both phones).
export const parkedCopy = {
  title: 'Where did I park?',
  /** The drive's end label and when it ended (as the drive rows say it), or the time alone. */
  line: (label: string | null, when: string): string => (label === null ? when : `${label} · ${when}`),
  openHint: 'Shows your car and you on a map',
  dismiss: 'Close',
  map: {
    close: 'Close',
    done: 'Done',
    /** The exit question, away from the car. */
    leaveTitle: 'Stop finding your car?',
    leaveBody: "You're not at your car yet.",
    stay: 'Keep looking',
    leave: 'Stop',
    /** The distance, read aloud. */
    spoken: (value: string, unitWord: string): string => `${value} ${unitWord} to your car`,
    arrived: "You're at your car",
    noMap: "The map isn't available on this phone.",
    noLocation: 'Turn on location to see where you are.',
    car: 'Your car',
    you: 'You',
  },
} as const;
