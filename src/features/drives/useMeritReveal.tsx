import type { MeritTier } from '@scoring';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, type LayoutChangeEvent } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from 'react-native-reanimated';

import { useTheme } from '@/ui';
import { haptics } from '@/ui/haptics';

import { glowShadow, MERIT_REVEAL, revealTimeline } from './meritReveal';
import type { MeritShineHandle } from './MeritShine';

/** The hero's box inside the score card's content (pt), once laid out. */
export type HeroBox = { x: number; y: number; width: number; height: number };

/**
 * `pending`: still finding out whether to play, or waiting to be seen (the hero waits unseen);
 * `playing`; `rest`: everything still.
 */
export type RevealPhase = 'pending' | 'playing' | 'rest';

/** The app is in front: a recap behind the lock screen or another app waits for it (`unknown`: no state known, taken as in front). */
const inFront = (s: string | null | undefined) => s !== 'background' && s !== 'inactive';

/**
 * The recap hero's merit reveal on a drive's first open (`MERIT_REVEAL`), scaled by its tier: the
 * hero rises in, the score counts up and lands with its pulse, and at the landing the tier's
 * moment plays: a feel (tier 2 up), the glow around the score card (tier 3 up), the thump, burst
 * and shine passes (tiers 4 and 5). It plays once per mount, only when `play` is true, and waits
 * unseen until the screen and the app are in front (a drive that ends with the phone locked plays
 * it when the driver comes back to it); a score that counts again later (an event removed) never
 * replays it, and the glow and parked shine follow the tier it has now. Leaving the screen, the
 * app going to the background, or a tap on the hero while it plays skips to the still end; a tap
 * on a resting tier 4 or 5 hero replays one pass.
 * Under Reduce Motion nothing moves: the glow and the shine rest from the start and only the feel
 * plays. Every move runs on the UI thread; the timers here only start them.
 */
export function useMeritReveal({ tier, play, active = true }: { tier: MeritTier | null; play: boolean | null; active?: boolean }) {
  const t = useTheme();
  const still = t.reduceMotion;
  const R = t.motion.reward;
  const p = tier === null ? null : MERIT_REVEAL[tier];
  // Whether the app is in front, as it changes.
  const [appInFront, setAppInFront] = useState(() => inFront(AppState.currentState));
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setAppInFront(inFront(s)));
    return () => sub.remove();
  }, []);
  const live = active && appInFront;
  // Set once the reveal has run its course or was skipped; everything else follows from the props.
  const [ended, setEnded] = useState(false);
  const wants = play === true && !still && !ended;
  // Set once a reveal that wants to play has a score to show and is in front: it begins.
  const [begun, setBegun] = useState(false);
  if (wants && live && tier !== null && !begun) setBegun(true);
  const phase: RevealPhase = play === null || (wants && !begun) ? 'pending' : wants ? 'playing' : 'rest';
  // Leaving the screen or the app mid-reveal: straight to the still end.
  if (!live && phase === 'playing') setEnded(true);
  const [burst, setBurst] = useState(0);
  const [box, setBox] = useState<HeroBox | null>(null);
  const started = useRef(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const shine = useRef<MeritShineHandle | null>(null);
  const attachShine = useCallback((h: MeritShineHandle | null) => {
    shine.current = h;
  }, []);

  const glowRest = p?.glow ? (p.glow.breathe ? 0.8 : 1) : 0;
  // Unseen until it is known whether to play, and until a reveal brings it in.
  const opacity = useSharedValue(phase === 'rest' || still ? 1 : 0);
  const y = useSharedValue(0);
  const scale = useSharedValue(1);
  const turn = useSharedValue(0);
  const glow = useSharedValue(phase === 'rest' ? glowRest : 0);
  const endBurst = useCallback(() => setBurst(0), []);

  const stop = useCallback(() => {
    for (const id of timers.current) clearTimeout(id);
    timers.current = [];
    for (const v of [opacity, y, scale, turn, glow]) cancelAnimation(v);
  }, [opacity, y, scale, turn, glow]);

  /** Everything still, where the reveal ends, for the tier the drive has now. */
  const settle = useCallback(() => {
    stop();
    opacity.set(1);
    y.set(0);
    scale.set(1);
    turn.set(0);
    glow.set(glowRest);
    shine.current?.rest();
  }, [stop, opacity, y, scale, turn, glow, glowRest]);

  // Start once, when it is known whether it is a first open, and the screen and the app are in front.
  useEffect(() => {
    if (started.current || phase === 'pending' || !live || tier === null || !p) return;
    started.current = true;
    const at = (ms: number, fn: () => void) => {
      timers.current.push(setTimeout(fn, ms));
    };
    const feel = () => {
      for (const h of p.haptics) {
        if (h.at > 0) at(h.at, () => haptics[h.feel]());
        else haptics[h.feel]();
      }
    };
    if (phase !== 'playing') {
      // A later open, or Reduce Motion (the feel still plays): the still end at once.
      settle();
      if (play && still) feel();
      return;
    }
    const tl = revealTimeline(tier);
    // The entrance: a short fade, and a rise (and a small grow from tier 3) sprung home.
    y.set(p.enter.y);
    scale.set(p.enter.scale);
    opacity.set(withTiming(1, { duration: R.enter }));
    y.set(withSpring(0, t.motion.spring[p.enter.spring]));
    scale.set(withSpring(1, t.motion.spring[p.enter.spring]));
    shine.current?.hide();
    at(tl.land, () => {
      feel();
      if (p.thump) {
        const step = { duration: R.thumpStep, easing: Easing.linear };
        y.set(withSequence(...p.thump.y.map((v) => withTiming(v, step))));
        turn.set(withSequence(...p.thump.deg.map((v) => withTiming(v, step))));
        if (p.thump.punch !== 1) scale.set(withSequence(withTiming(p.thump.punch, { duration: R.thumpStep * 2 }), withTiming(1, { duration: R.thumpStep * 3 })));
      }
      if (p.glow) {
        glow.set(
          p.glow.breathe
            ? withSequence(withTiming(1, { duration: R.settle * 0.75 }), withTiming(glowRest, { duration: R.settle * 0.75 }))
            : withTiming(1, { duration: R.settle })
        );
      }
      if (p.burst) setBurst((k) => k + 1);
      shine.current?.run(p.shine.sweeps, p.shine.mode === 'sweep' ? tl.sweeps[0]! - tl.land : 0);
    });
    at(tl.rest, () => setEnded(true));
    // Runs once per mount (`started`); later changes of tier only move the resting state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, live, tier]);

  // Ended early (skipped) or on time: everything to its still end.
  useEffect(() => {
    if (ended) settle();
  }, [ended, settle]);
  // At rest, a new tier's glow strength.
  useEffect(() => {
    if (phase === 'rest') glow.set(glowRest);
  }, [phase, glowRest, glow]);
  // Gone: stop everything.
  useEffect(() => stop, [stop]);

  const heroStyle = useAnimatedStyle(() => ({
    opacity: opacity.get(),
    transform: [{ translateY: y.get() }, { rotate: `${turn.get()}deg` }, { scale: scale.get() }],
  }));
  const glowStyle = useAnimatedStyle(() => ({ opacity: glow.get() }));

  const replayable = !still && tier !== null && tier >= 4;
  /** A tap on the hero: skip a reveal in play to its end (any tier); replay one pass on a resting tier 4 or 5. */
  const tap = useCallback(() => {
    if (phase === 'playing') setEnded(true);
    else if (phase === 'rest' && replayable) shine.current?.run(1, 0);
  }, [replayable, phase]);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const { x, y: top, width, height } = e.nativeEvent.layout;
    setBox((b) => (b && b.x === x && b.y === top && b.width === width && b.height === height ? b : { x, y: top, width, height }));
  }, []);

  return {
    phase,
    /** The facts count up (remounted with this key as the reveal starts, so the count begins at 0). */
    countUp: phase === 'playing',
    factsKey: phase === 'pending' ? 'wait' : 'shown',
    countMs: p?.countMs ?? t.motion.countUp,
    pulse: p?.pulse ?? 1.1,
    heroStyle,
    glowStyle,
    /** Hand to `MeritShine`'s `ref`. */
    attachShine,
    /** The shine starts unseen while a reveal has yet to reach it. */
    shineHidden: phase !== 'rest',
    /** The landing's burst, keyed so each one mounts afresh; null when none plays (or the reveal was skipped). */
    burst: burst > 0 && !ended ? burst : null,
    endBurst,
    box,
    onLayout,
    /** The hero takes a touch: while a reveal plays (to skip it), and on a resting tier 4 or 5 (to replay a pass). */
    tappable: phase === 'playing' || (phase === 'rest' && replayable),
    tap,
  };
}

/** The tier's glow behind the score card (tiers 3 to 5): its shadow, faded by the reveal. Decoration only. */
export function MeritGlow({ tier, radius, style }: { tier: MeritTier; radius: number; style: ReturnType<typeof useMeritReveal>['glowStyle'] }) {
  const g = MERIT_REVEAL[tier].glow;
  if (!g) return null;
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID="summary-glow"
      style={[StyleSheet.absoluteFill, { borderRadius: radius, borderCurve: 'continuous', boxShadow: glowShadow(g) }, style]}
    />
  );
}
