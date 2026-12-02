import { useLocalSearchParams } from 'expo-router';

import { PublicProfileScreen } from '@/features/profile/PublicProfileScreen';

/**
 * `/u/<username>`: another driver's public profile (also where `roadwise://add/<username>` lands).
 * `?added=1`: opened from their friend invite (`/f/<code>`), so it says you're now friends.
 */
export default function PublicProfileRoute() {
  const { username, added } = useLocalSearchParams<{ username?: string | string[]; added?: string | string[] }>();
  return <PublicProfileScreen username={typeof username === 'string' ? username : ''} added={added === '1'} />;
}
