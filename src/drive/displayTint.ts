// The speed's colour as the driving screen's numeral wears it (modes plan §3.10). The display
// state carries it into the Live Activity's push-to-start request, whose contract has it; the lock
// screen shows the limit's colour step instead (limitLevel.ts).
import { numeralRamp, rampColor, speedingTint } from '@/ui/drive/halo';
import { hudPalette } from '@/ui/drive/hudTokens';

/**
 * `#RRGGBB` for the speed numeral at `speedingRatio` (the speed shown over the limit the sign
 * shows) and that limit (mph): the HUD halo's numeral ramp at its tint (`speedingTint`: 0 at the
 * limit, half way at its speeding line, full red past it), in the day or night palette. Null
 * (plain white) at or under the limit and with no ratio or limit.
 */
export function speedTintOf(ratio: number | null, limitMph: number | null, night: boolean): string | null {
  const s = speedingTint(ratio, limitMph);
  return s > 0 ? rampColor(numeralRamp(hudPalette(night)), s) : null;
}
