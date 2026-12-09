import { View } from 'react-native';

import { Card, Divider, SectionHeader, Text, useTheme } from '@/ui';

import { dashpalCopy } from '../copy';

const copy = dashpalCopy.screen.controls;

/**
 * Settings › DashPal's "Controls": DashPal's one button as a two-column table, one row per control
 * (what to do, then what it does in a word or two). Each row is one element for a screen reader,
 * read as one sentence ("Hold for 3 seconds: Turn off"). The same on iOS and Android.
 */
export function ControlsCard() {
  const th = useTheme();
  return (
    <View style={{ gap: th.space.sm }} testID="dashcam-controls">
      <SectionHeader title={copy.title} />
      <Card padded={false}>
        {copy.rows.map((r, i) => (
          <View key={r.press}>
            {i > 0 ? <Divider inset={th.space.lg} /> : null}
            <View
              accessible
              accessibilityLabel={copy.label(r.said, r.does)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: th.space.md, minHeight: 44, paddingVertical: th.space.sm, paddingHorizontal: th.space.lg }}
              testID={`dashcam-control-${i}`}
            >
              <Text variant="body" style={{ flex: 1, fontWeight: '600' }}>
                {r.press}
              </Text>
              <Text variant="body" tone="muted" style={{ flex: 1 }}>
                {r.does}
              </Text>
            </View>
          </View>
        ))}
      </Card>
    </View>
  );
}
