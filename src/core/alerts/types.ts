// The in-drive alert contract (product spec "Driving screen": audio first, a distinct tone per
// category, an optional short voice line, a haptic; no full-screen overlays).
import type { EventType } from '@scoring';

/** The three tones: 1 the soft chime, 2 the warning, 3 the urgent one. */
export type AlertLevel = 1 | 2 | 3;

/** A phone-engine event or the break reminder (`src/drive/breakWatch.ts`). */
export type AlertKind = EventType | 'break';

/** How hard an alert vibrates: 1 is one short pulse, 4 the longest, heaviest pattern. */
export type HapticIntensity = 1 | 2 | 3 | 4;

/**
 * The driver's alert style (Alerts and sounds): `both` is the default; `vibration` plays no tone
 * and no voice and never touches the audio session; `sound` never vibrates.
 */
export type AlertStyle = 'both' | 'vibration' | 'sound';

/** The words a voice line speaks (≤ 3 words). */
export type AlertVoiceKey = string;

export interface AlertDecision {
  id: string;
  level: AlertLevel;
  kind: AlertKind;
  /** epoch ms — the `ts` of the row that produced it, never wall-clock. */
  ts: number;
  /** Spoken when the voice setting is on and no call is active (level 2 and up, or any level with `voiceAlways`). */
  voice?: AlertVoiceKey;
  /** How hard this alert vibrates; absent, the player maps it from the level. */
  intensity?: HapticIntensity;
  /** Decided but not to be delivered. The player ignores such a decision outright. */
  suppressed?: boolean;
  /**
   * Re-read as the item starts, next to `deliverable()`: false drops it without touching a port
   * (an alert whose moment passed while an earlier item played).
   */
  stillWanted?: () => boolean;
  /**
   * Speak the voice line even with the voice setting off, at any level (never on a call or
   * vibration-only): the break reminder's soft tone and words.
   */
  voiceAlways?: true;
  /**
   * Keep the audio session active after this item: a repeating speeding alert keeps music ducked
   * between its repeats. The next item without it, `stopCurrent()` or `release(kind)` releases the session.
   */
  holdSession?: true;
}
