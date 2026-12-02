import { useLocalSearchParams } from 'expo-router';

import { InviteScreen } from '@/features/friends/InviteScreen';

/**
 * `/f/<code>`: a friend's invite link (`roadwise://f/<code>`, or `https://getroadwise.app/f/<code>`
 * in EAS builds). Opening it makes the two drivers friends at once.
 */
export default function FriendInviteRoute() {
  const { code } = useLocalSearchParams<{ code?: string | string[] }>();
  return <InviteScreen code={typeof code === 'string' ? code : ''} />;
}
