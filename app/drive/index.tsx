import { HudScreen } from '@/features/drive/HudScreen';

/**
 * `/drive` — the full-screen driving screen. The root stack pushes it as a card that slides up from
 * the bottom, with no swipe-back; `LockoutGate` keeps the screen awake and swallows Android back
 * while recording.
 */
export default function DrivingRoute() {
  return <HudScreen />;
}
