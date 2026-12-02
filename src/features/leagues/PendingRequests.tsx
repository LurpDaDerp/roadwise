import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { useFriends, useServerAction, type FriendsList, type PublicCard } from '@/features/social/api';
import { profileHref } from '@/features/social/links';
import { Avatar, Banner, Button, Card, Divider, Text, useTheme } from '@/ui';

import { leaguesCopy } from './copy';

const copy = leaguesCopy.pending;

/** The requests without any card that has no username: it could not be shown, opened or answered. */
export function namedRequests(d: FriendsList | undefined): Pick<FriendsList, 'incoming' | 'outgoing'> {
  const keep = (cs: PublicCard[] | undefined) => (cs ?? []).filter((c) => !!c.username);
  return { incoming: keep(d?.incoming), outgoing: keep(d?.outgoing) };
}

/**
 * The Friends tab's Pending card: requests to you (Accept / Decline) first, then the ones you sent
 * (Cancel). Tapping a name opens that driver's profile. Nothing shows when no request is waiting.
 * It sits on the sky, so it is one card with its own heading.
 */
export function PendingRequests() {
  const t = useTheme();
  const router = useRouter();
  const friends = useFriends();
  const action = useServerAction();
  // The busy button: `accept:` / `decline:` / `cancel:` and the user id, so Decline never spins
  // Accept although both answer with the same call.
  const [busyId, setBusyId] = useState<string | null>(null);
  const { incoming, outgoing } = namedRequests(friends.data);
  if (incoming.length + outgoing.length === 0) return null;

  const act = (id: string, fn: string, args: Record<string, unknown>) => {
    setBusyId(id);
    void action.run(fn, args).finally(() => setBusyId(null));
  };
  const open = (u: string) => router.push(profileHref(u));

  return (
    <Card testID="pending-requests" style={{ gap: t.space.sm }}>
      <Text variant="headline" accessibilityRole="header">
        {copy.title}
      </Text>
      {action.error ? <Banner tone="danger" message={action.error} testID="pending-error" /> : null}
      {incoming.map((c, i) => (
        <View key={`in-${c.user_id}`} style={{ gap: t.space.sm }}>
          {i > 0 ? <Divider /> : null}
          <Person card={c} subtitle={copy.incoming} onPress={() => open(c.username)} testID={`incoming-${c.username}`} />
          <View style={{ flexDirection: 'row', gap: t.space.sm }}>
            <Button
              label={copy.accept}
              icon="checkmark"
              size="sm"
              variant="primary"
              loading={busyId === `accept:${c.user_id}`}
              disabled={busyId !== null}
              onPress={() => act(`accept:${c.user_id}`, 'respond_friend_request', { p_user_id: c.user_id, p_accept: true })}
              accessibilityHint={copy.acceptHint(c.username)}
              style={{ flex: 1 }}
              testID={`accept-${c.username}`}
            />
            <Button
              label={copy.decline}
              size="sm"
              variant="secondary"
              loading={busyId === `decline:${c.user_id}`}
              disabled={busyId !== null}
              onPress={() => act(`decline:${c.user_id}`, 'respond_friend_request', { p_user_id: c.user_id, p_accept: false })}
              accessibilityHint={copy.declineHint(c.username)}
              style={{ flex: 1 }}
              testID={`decline-${c.username}`}
            />
          </View>
        </View>
      ))}
      {outgoing.map((c, i) => (
        // Cancel sits beside the name, not inside it: the name is one button for VoiceOver, which
        // would hide a button nested in it.
        <View key={`out-${c.user_id}`} style={{ gap: t.space.sm }}>
          {incoming.length + i > 0 ? <Divider /> : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space.sm }}>
            <View style={{ flex: 1 }}>
              <Person card={c} subtitle={copy.outgoing} onPress={() => open(c.username)} testID={`outgoing-${c.username}`} />
            </View>
            <Button
              label={copy.cancel}
              size="sm"
              variant="ghost"
              loading={busyId === `cancel:${c.user_id}`}
              disabled={busyId !== null}
              onPress={() => act(`cancel:${c.user_id}`, 'cancel_friend_request', { p_user_id: c.user_id })}
              accessibilityHint={copy.cancelHint(c.username)}
              testID={`cancel-${c.username}`}
            />
          </View>
        </View>
      ))}
    </Card>
  );
}

/** A name with its avatar and a line under it; one button that opens the profile. */
function Person({ card, subtitle, onPress, testID }: { card: PublicCard; subtitle: string; onPress: () => void; testID: string }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${card.username}, ${subtitle}`}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: t.space.md, minHeight: t.size.touch, opacity: pressed ? 0.7 : 1 })}
    >
      <Avatar username={card.username} size="sm" />
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="headline" numberOfLines={1}>
          {card.username}
        </Text>
        <Text variant="footnote" tone="muted" numberOfLines={1}>
          {subtitle}
        </Text>
      </View>
    </Pressable>
  );
}
