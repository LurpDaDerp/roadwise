import { Ionicons } from '@expo/vector-icons';
import { useRouter, type Href } from 'expo-router';
import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import { useMySummary } from '@/data/server/summary';
import { useSession } from '@/data/supabase/session';
import { Section, TopBar } from '@/features/settings/parts';
import { searchQuery, useFriendInvite, useSearchUsers } from '@/features/social/api';
import { friendInviteLink, INVITE_CODE_RE, profileHref } from '@/features/social/links';
import { shareLink } from '@/features/social/shareLink';
import { Avatar, Button, Card, ListRow, Screen, Skeleton, Text, useFontScale, useTheme } from '@/ui';

import { friendsCopy as copy } from './copy';

export const SCAN_HREF = '/friends/scan' as Href;
export const SEARCH_DEBOUNCE_MS = 350;

/** `text`, settled for `ms`. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/**
 * `/friends/add`: search by username (3+ letters, debounced; a leading @ is ignored; adding from a
 * result is a request), your own QR code (your friend invite link, `friendInviteLink`, also
 * shareable: whoever scans or opens it is your friend at once), and the way to scan a friend's.
 */
export function AddFriendsScreen({ debounceMs = SEARCH_DEBOUNCE_MS }: { debounceMs?: number }) {
  const th = useTheme();
  const scale = useFontScale();
  const router = useRouter();
  const summary = useMySummary();
  const { profile } = useSession();
  // The session's profile (cached on the phone) has the name too, so the name shows before the
  // summary's first answer; every driver here has a username.
  const me = summary.data?.profile.username ?? profile?.username ?? null;
  // The invite code is made once on the server and kept, so it is read rarely.
  const invite = useFriendInvite({ enabled: me !== null });
  const [text, setText] = useState('');
  // Usernames show as "@maya" across the app, so "@maya" searches for "maya".
  const bare = text.trim().replace(/^@/, '');
  const query = searchQuery(useDebounced(bare, debounceMs));
  const results = useSearchUsers(query);
  const typed = bare.length;

  const code = typeof invite.data === 'string' && INVITE_CODE_RE.test(invite.data) ? invite.data : null;
  const link = code ? friendInviteLink(code) : null;

  return (
    <Screen scroll testID="add-friends-screen">
      <TopBar title={copy.addTitle} />

      <View style={{ gap: th.space.sm }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: th.space.sm,
            minHeight: 48 * scale,
            paddingHorizontal: th.space.md,
            borderRadius: th.radius.pill,
            backgroundColor: th.colors.surface,
            borderWidth: 1.5,
            borderColor: th.colors.border,
          }}
        >
          <Ionicons name="search" size={th.size.icon} color={th.colors.textMuted} />
          <TextInput
            testID="friends-search"
            accessibilityLabel={copy.searchLabel}
            accessibilityHint={copy.searchHint}
            value={text}
            onChangeText={setText}
            placeholder={copy.searchPlaceholder}
            placeholderTextColor={th.colors.textSubtle}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            spellCheck={false}
            maxLength={21}
            allowFontScaling={false}
            returnKeyType="search"
            style={{ flex: 1, color: th.colors.text, fontSize: 17 * scale, paddingVertical: th.space.sm }}
          />
        </View>
        {typed > 0 && typed < 3 ? (
          <Text variant="footnote" tone="muted">
            {copy.searchHint}
          </Text>
        ) : null}
      </View>

      {query !== null ? (
        results.data ? (
          results.data.length === 0 ? (
            <Text variant="subhead" tone="muted" testID="search-empty">
              {copy.noResults(query)}
            </Text>
          ) : (
            <Section testID="search-results">
              {results.data.map((r) => (
                <ListRow
                  key={r.user_id}
                  title={r.username}
                  subtitle={r.safety_rating !== null && r.ranked !== false ? copy.rating(r.safety_rating) : undefined}
                  leading={<Avatar username={r.username} size="md" />}
                  onPress={() => router.push(profileHref(r.username))}
                  testID={`result-${r.username}`}
                />
              ))}
            </Section>
          )
        ) : results.isError ? (
          <Text variant="subhead" tone="danger" testID="search-error">
            {copy.searchError}
          </Text>
        ) : (
          <Skeleton width="100%" height={56} />
        )
      ) : null}

      <Card testID="my-code" style={{ alignItems: 'center', gap: th.space.md }}>
        <Text variant="title3">{copy.myCode}</Text>
        {!me ? (
          <Text variant="subhead" tone="muted">
            {copy.noUsername}
          </Text>
        ) : link ? (
          <>
            <View
              accessible
              accessibilityRole="image"
              accessibilityLabel={`${copy.myCode}: ${me}`}
              style={{ padding: th.space.md, backgroundColor: '#FFFFFF', borderRadius: th.radius.lg }}
            >
              <QRCode value={link} size={200} color="#111113" backgroundColor="#FFFFFF" ecl="M" />
            </View>
            <Text variant="headline">{`@${me}`}</Text>
            <Text variant="subhead" tone="muted" style={{ textAlign: 'center' }}>
              {copy.myCodeBody}
            </Text>
            <Button
              label={copy.share}
              icon="share-outline"
              variant="ghost"
              size="md"
              onPress={() => {
                void shareLink({ line: copy.shareLine, link }).catch(() => {});
              }}
              testID="share-link"
            />
          </>
        ) : invite.isError ? (
          <>
            <Text variant="subhead" tone="muted" testID="my-code-error">
              {copy.codeError}
            </Text>
            <Button label={copy.retry} variant="secondary" size="md" onPress={() => void invite.refetch()} testID="my-code-retry" />
          </>
        ) : (
          <Skeleton width={232} height={232} radius={th.radius.lg} testID="my-code-loading" />
        )}
      </Card>

      <Button label={copy.scan} icon="scan" onPress={() => router.push(SCAN_HREF)} testID="scan-code" />
    </Screen>
  );
}
