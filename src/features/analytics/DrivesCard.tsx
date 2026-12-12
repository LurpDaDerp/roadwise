import { Ionicons } from '@expo/vector-icons';
import { View } from 'react-native';

import { recapCopy } from '@/features/drives/copy';
import { Card, Text, useTheme } from '@/ui';

import { analyticsCopy } from './copy';

const c = analyticsCopy.drives;

/**
 * "Your drives": the whole card is one button with a chevron that opens the drive history (Home's
 * Recent drives "See all" opens the same page). Under the title "Every drive, week by week", then
 * "4 passenger rides this month" when the driver claimed any (`passengerRides`).
 */
export function DrivesCard({ onOpen, passengerRides = null }: { onOpen: () => void; passengerRides?: number | null }) {
  const t = useTheme();
  const rides = passengerRides !== null && passengerRides > 0 ? recapCopy.passengerRides(passengerRides) : null;
  return (
    <Card onPress={onOpen} accessibilityLabel={[c.title, c.line, rides].filter(Boolean).join(', ')} accessibilityHint={c.hint} testID="analytics-drives">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space.md }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text variant="title3">{c.title}</Text>
          <Text variant="subhead" tone="muted">
            {c.line}
          </Text>
          {rides !== null ? (
            <Text variant="footnote" tone="muted" testID="analytics-passenger-rides">
              {rides}
            </Text>
          ) : null}
        </View>
        <Ionicons name="chevron-forward" size={t.size.icon} color={t.colors.textSubtle} accessible={false} />
      </View>
    </Card>
  );
}
