// DashPal's words (plan §7.9, §7.10). Plain, short, second person; only what the app and the
// dashcam actually do. The product name is DashPal; its Bluetooth name is `DashPal-XXXX`.
import type { ViewReason } from './protocol';

export const dashpalCopy = {
  name: 'DashPal',

  settingsRow: { title: 'DashPal', subtitle: { unpaired: 'Set up your dashcam', paired: (state: string) => state } },

  screen: {
    title: 'DashPal',
    intro:
      'DashPal is a dashcam that watches for drowsiness and eyes off the road. It plays its alerts itself, and its events count toward Attention.',
    setUp: 'Set up DashPal',
    status: {
      connected: 'Connected',
      monitoring: 'Connected · Monitoring',
      calibrating: 'Connected · Calibrating',
      /** STATUS state 5 outside a drive: DashPal watches only during a drive */
      standby: 'Connected · Waiting for a drive',
      /** STATUS state 5 during a drive (it pauses when it gets too hot) */
      paused: 'Connected · Paused',
      notInRange: 'Not in range',
      bluetoothOff: 'Bluetooth is off',
      notAllowed: 'Bluetooth not allowed',
      needsRepair: 'Needs pairing again',
      downgrade: 'Update DashPal',
      updateApp: 'Update RoadWise',
      unverified: 'Can’t verify DashPal',
      /** In green right after a setup on Settings › DashPal finished, while DashPal waits for a drive; not on a later visit. */
      justPaired: 'Connected. Attention monitoring will start on your next drive',
    },
    fix: {
      notInRange: 'Your phone connects when DashPal is on and nearby.',
      bluetoothOff: 'Turn on Bluetooth to connect to your DashPal.',
      notAllowed: 'Allow Bluetooth for RoadWise in Settings to connect to your DashPal.',
      needsRepair: 'Your DashPal doesn’t know this phone anymore. Set it up again.',
      downgrade: 'This DashPal needs a firmware update.',
      updateApp: 'Update RoadWise to reconnect to this DashPal.',
      unverified: 'Your phone can’t verify this DashPal. If this doesn’t go away, set it up again.',
      openSettings: 'Open Settings',
      setUpAgain: 'Set up again',
    },
    test: 'Play test sound',
    recalibrate: 'Recalibrate',
    addPhone: 'Add another phone',
    addPhoneSheet: {
      title: 'Add another phone',
      body: 'On the other phone, open RoadWise and go to Settings › DashPal › Set up DashPal.',
      left: (time: string) => `Pairing is open for ${time}`,
      ended: 'Pairing is closed. Open it again to add a phone.',
      done: 'Done',
    },
    addPhoneNeedsLink: 'Connect to your DashPal first.',
    newPhone: 'A new phone is paired with your DashPal. If it isn’t yours, hold DashPal’s button for 10 seconds to forget all phones.',
    newPhoneOk: 'OK',
    /** Home's card closes with its ✕. */
    newPhoneDismiss: 'Close',
    phonesPaired: (n: number) => `Phones paired: ${n}`,
    phonesPairedHelp: 'Don’t recognize a phone? Hold DashPal’s button for 10 seconds to forget all phones, then set up your phone again.',
    forget: 'Forget DashPal',
    forgetConfirm: {
      title: 'Forget DashPal?',
      body: 'This phone won’t get DashPal’s events anymore.',
      confirm: 'Forget',
      cancel: 'Cancel',
    },
    /** Settings › DashPal's table of the button's controls: what to do, and what it does. */
    controls: {
      title: 'Controls',
      rows: [
        { press: 'Press', said: 'Press', does: 'Turn on' },
        { press: 'Press while pairing', said: 'Press while pairing', does: 'Stop pairing' },
        { press: 'Double press', said: 'Double press', does: 'Pair a phone' },
        { press: 'Hold 3 s', said: 'Hold for 3 seconds', does: 'Turn off' },
        { press: 'Hold 10 s', said: 'Hold for 10 seconds', does: 'Forget phones' },
      ],
      /** A row as one sentence for a screen reader. */
      label: (said: string, does: string) => `${said}: ${does}`,
    },
    notConnected: 'Connect to your DashPal first.',
    commandFailed: "That didn't reach your DashPal. Try again.",
    /** The camera needs re-aiming (STATUS bit 7) and the re-aim sheet the Recalibrate row opens. */
    reaim: {
      needs: 'Camera needs adjusting',
      title: 'Adjust DashPal’s camera',
      good: 'Good position. Sit as you drive, look at the road, then select Done.',
      privacy: 'The picture goes only to this phone and is never saved.',
      recalibrates: 'When you select Done, DashPal relearns where the road is.',
      offline: 'Connect to DashPal first. Turn on the car and keep RoadWise open.',
      unsupported: 'This DashPal needs a firmware update to show its camera here. Select Done to recalibrate it.',
      refused: {
        drive: 'Finish your drive first.',
        budget: 'You’ve used up the camera view time. Press DashPal’s button twice for 10 more minutes.',
        busy: 'Another device is using the camera view.',
        camera: 'DashPal’s camera isn’t ready. Try again in a moment.',
        memory: 'DashPal’s camera isn’t ready. Try again in a moment.',
        no_state: 'The picture stopped. Try again.',
        mtu: 'Your phone’s Bluetooth can’t show the picture.',
        not_allowed: 'Another phone is setting up DashPal. Try again later.',
        hold_ended: 'The picture stopped. Try again.',
        ok: 'The picture stopped. Try again.',
      } as Readonly<Record<ViewReason, string>>,
      tryAgain: 'Try again',
      done: 'Done',
      /** Home's card by how much of the face the camera clips (STATUS `aim_level`): 1 slightly, 2 partly, 3 mostly or fully. */
      home: {
        1: { title: 'Nudge DashPal’s angle', body: 'Your face is near the edge of DashPal’s camera view. Tilt or turn it a little.' },
        2: { title: 'Adjust DashPal’s angle', body: 'Part of your face is outside DashPal’s camera view. Tilt or turn it while you watch the picture.' },
        3: { title: 'Re-aim DashPal', body: 'DashPal can’t see your face. Re-aim it while you watch its camera view.' },
      },
      homeHint: 'Opens DashPal’s camera view',
      homeNotNow: 'Not now',
    },
  },

  setup: {
    permission: 'RoadWise needs Bluetooth to find your DashPal.',
    denied: 'Bluetooth isn’t allowed for RoadWise. Allow it in Settings, then try again.',
    off: 'Turn on Bluetooth, then try again.',
    unavailable: 'This phone can’t connect to DashPal.',
  },

  /** The setup sheet's words (screen 1 the DashPal and Pair, screen 2 how to aim it, screen 3 the picture). */
  wizard: {
    card: {
      new: { title: (n: string) => `Pair ${n}?`, subtitle: 'A new DashPal is nearby.' },
      again: { title: (n: string) => `Set up ${n} again?`, subtitle: 'It doesn’t recognize this phone anymore.' },
      hint: 'Opens setup',
      notNow: 'Not now',
    },
    cancel: 'Cancel',
    cancelLabel: 'Cancel setup',
    close: 'Close',
    step: (i: number, n: number) => `Step ${i} of ${n}`,
    search: {
      title: 'Looking for your DashPal…',
      body: 'Turn on DashPal. If it doesn’t appear, press its button twice.',
      chooseTitle: 'Which DashPal is yours?',
      chooseNew: 'New',
      chooseOpen: 'Has phones paired',
    },
    confirm: {
      title: (n: string) => `Pair ${n}?`,
      titleAgain: (n: string) => `Set up ${n} again`,
      body: 'Make sure this is the DashPal in your car. Its light fades in and out when it’s ready to pair.',
      note: 'Next, you’ll see your face through its camera, so you’ll know it’s yours.',
      replaces: (from: string) => `This replaces ${from} on this phone.`,
      pair: 'Pair',
    },
    pressButton: 'Press DashPal’s button twice.',
    waitingBusy: 'Another phone is setting up this DashPal. Waiting…',
    connecting: {
      title: (n: string) => `Connecting to ${n}…`,
      body: 'Other phones can’t pair with it while you set it up.',
      done: 'Connected',
      reconnecting: 'Reconnecting…',
    },
    holdLeft: (s: number) => `Finish setup within ${Math.floor(Math.max(0, s) / 60)}:${String(Math.max(0, s) % 60).padStart(2, '0')}`,
    instructions: {
      title: 'Aim DashPal at your face',
      steps: [
        'Place DashPal low in front of you, where it sees your face without blocking the road.',
        'Select Start, then move DashPal until your whole face is in the picture, not cut off at the edges, and the frame turns blue.',
        'Sit as you drive and look at the road. If the frame stays blue, select Next.',
      ],
      privacy: 'The picture goes only to this phone and is never saved.',
      start: 'Start',
      nextSkip: 'Next',
      aimedElsewhere: 'Your other phone already aimed DashPal.',
    },
    aim: {
      title: 'Aim DashPal',
      starting: 'Starting the camera…',
      stalled: 'The picture stopped. Hold on…',
      waiting: 'Waiting for the picture…',
      good: 'Good position',
      /** By the hint DashPal sends; 2 and 3 are the picture's sides as the phone shows it (a mirror), see `aim.ts`. 12 (tilted) has no line: the picture turns upright by itself, so it reads as the generic line. */
      hint: {
        0: 'Good position. Sit as you drive, look at the road, then select Next.',
        1: 'Can’t see your face. Point DashPal at your face.',
        2: 'Your face is near the left edge. Turn DashPal to center it.',
        3: 'Your face is near the right edge. Turn DashPal to center it.',
        4: 'Your face is near the top. Tilt DashPal up a little.',
        5: 'Your chin is near the bottom. Tilt DashPal down a little.',
        6: 'DashPal is too close. Move it farther from your face.',
        7: 'DashPal is too far away. Move it closer to you.',
        8: 'DashPal is too far to your right. Move it more in front of you.',
        9: 'DashPal is too far to your left. Move it more in front of you.',
        10: 'DashPal is too high. Move it down near your eye level.',
        11: 'DashPal is too low. Move it a little higher.',
        13: 'It’s too dark to see your face well. Add some light.',
      } as Readonly<Record<number, string>>,
      hintUnknown: 'Keep your whole face in the picture and adjust DashPal until it shows Good position.',
      refused: {
        drive: 'Finish your drive first.',
        budget: 'You’ve used up the aiming time for now. Press DashPal’s button twice to aim it again.',
        busy: 'DashPal’s camera is busy. Try again in a moment.',
        camera: 'DashPal’s camera isn’t ready. Try again in a moment.',
        memory: 'DashPal’s camera isn’t ready. Try again in a moment.',
        no_state: 'The picture stopped. Try again.',
        mtu: 'Your phone’s Bluetooth can’t show the picture. Continue without it.',
        not_allowed: 'Your other phone already aimed DashPal.',
        hold_ended: 'Setup ended. Try again.',
        ok: 'The picture stopped. Try again.',
      },
      videoLabel: 'What DashPal’s camera sees',
      next: 'Next',
      tryAgain: 'Try again',
    },
    finishing: 'Finishing…',
    done: {
      title: 'DashPal is ready',
      body: (n: string) => `${n} connects on its own whenever it’s on and nearby.`,
      phones: (k: number) => `${k} phones are paired with this DashPal.`,
      notAllYours: 'If some aren’t yours, hold DashPal’s button for 10 seconds to forget all phones.',
      aimedElsewhere: 'Your other phone already aimed it.',
      button: 'Done',
    },
    cancelConfirm: {
      title: 'Stop setting up DashPal?',
      before: 'DashPal won’t be paired with this phone.',
      after: 'DashPal will be unpaired from this phone.',
      stop: 'Stop setup',
      keep: 'Keep setting up',
    },
    failed: {
      not_found: (n: string | null) => `Couldn’t reach ${n ?? 'your DashPal'}. Make sure it’s on and nearby.`,
      none_nearby: 'Couldn’t find a DashPal ready to pair. Make sure it’s on and nearby, then press its button twice.',
      window_closed: (n: string | null) => `${n ?? 'Your DashPal'} isn’t ready to pair anymore. Press its button twice, then try again.`,
      setup_busy: 'Another phone is setting up this DashPal. Try again in a moment.',
      unverified: 'Couldn’t verify this DashPal.',
      update_firmware: 'Update this DashPal’s firmware, then set it up.',
      update_app: 'Update RoadWise, then set up this DashPal.',
      mtu: 'Couldn’t connect securely. Turn Bluetooth off and back on, then try again.',
      ios_forget_first:
        'Your phone remembers an old pairing. In Settings › Bluetooth, select ⓘ next to DashPal, select Forget This Device, and then try again.',
      lost: (n: string | null) => `Lost the connection to ${n ?? 'your DashPal'}. Try again.`,
      expired: 'Setup took too long. Try again.',
      save_failed: 'DashPal couldn’t save the pairing. Try again.',
      error: 'That didn’t work. Try again.',
      busy: 'Finish your drive first.',
      tryAgain: 'Try again',
      close: 'Close',
    },
  },

  onboarding: {
    title: 'Do you have a DashPal dashcam?',
    body: 'Set it up now, or later in Settings.',
    /** What setting it up asks the phone for (Bluetooth scans use location on Android 11 and lower). */
    asks: (platform: 'ios' | 'android', androidApi: number | null): string =>
      platform === 'ios'
        ? 'Setting it up asks for Bluetooth.'
        : (androidApi ?? 31) >= 31
          ? 'Setting it up asks for Nearby devices (Bluetooth).'
          : 'Setting it up uses Location to find it.',
    find: 'Find your DashPal',
    notNow: 'Not now',
  },

  chip: 'DashPal',
} as const;
