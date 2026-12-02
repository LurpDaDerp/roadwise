/**
 * Sharing a Wrapped, two ways:
 *
 * - **Share link** (`shareWrapped`): the month's link with a line, through `shareLink`, so it lands
 *   as a preview card (the website's Wrapped picture, title and address) in Messages, WhatsApp and
 *   the like. The link is made (or refreshed) on the server only at share time
 *   (`create_wrapped_share`); a friend with RoadWise opens it to see the month.
 * - **Share image** (`shareWrappedImage`): the summary card as a 9:16 picture, for a story or a
 *   chat, with no link and nothing on the server. React Native's `Share` on iPhone; drive-sense's
 *   chooser on Android (with Save image), or expo-sharing's sheet in a build without it.
 */
import { nativeShareImage } from '@drive-sense';
import * as Sharing from 'expo-sharing';
import type { RefObject } from 'react';
import { PixelRatio, Platform, Share, type View } from 'react-native';
import { captureRef } from 'react-native-view-shot';

import { createWrappedShare, type WrappedCore } from '@/data/server/wrapped';
import { wrappedLink } from '@/features/social/links';
import { shareLink } from '@/features/social/shareLink';
import { removeShareImage } from '@/lib/shareImages';

import { archetypeName } from './archetypes';
import { wrappedCopy as copy } from './copy';
import { monthName } from './month';
import { CARD_EXPORT } from './SummaryCard';

/** "My October on RoadWise: Spotless commuter." (the link goes with it, `shareLink`). */
export function shareLine(core: Pick<WrappedCore, 'month' | 'archetype'>): string {
  return copy.summary.shareLine(monthName(core.month), archetypeName(core.archetype));
}

/**
 * The size to ask `captureRef` for so the image comes out at `CARD_EXPORT` pixels. iOS reads the size
 * in points and draws at the screen's scale, so it gets the pixel size over the pixel ratio; Android
 * reads it in pixels.
 */
export function exportSize(): { width: number; height: number } {
  if (Platform.OS !== 'ios') return { ...CARD_EXPORT };
  const r = PixelRatio.get() || 1;
  return { width: CARD_EXPORT.width / r, height: CARD_EXPORT.height / r };
}

/** Makes the month's link, then opens the share sheet with it and the line. Throws when either fails. */
export async function shareWrapped(core: Pick<WrappedCore, 'month' | 'archetype'>): Promise<void> {
  const id = await createWrappedShare(core.month);
  await shareLink({ line: shareLine(core), link: wrappedLink(id) });
}

/**
 * Captures the card and opens the share sheet with the image alone. Throws when either fails.
 *
 * iPhone: the captured image is deleted however the sheet ends (it is done with the file by then).
 * Android: the chooser answers once it is up, and the app picked may still be reading the image, so
 * a handed-over image stays for the sweep of share files 10 minutes old (`sweepStaleShareFiles`);
 * one never handed over goes at once. expo-sharing's sheet keeps its image the same way.
 */
export async function shareWrappedImage(card: RefObject<View | null>): Promise<void> {
  const uri = await captureRef(card, { format: 'png', quality: 1, result: 'tmpfile', ...exportSize() });
  const native = Platform.OS === 'android' ? nativeShareImage() : null;
  let handed = false;
  try {
    if (native) {
      handed = await native(uri);
      if (!handed) throw new Error('share sheet did not open');
    } else if (Platform.OS === 'ios') {
      await Share.share({ url: uri });
    } else {
      await Sharing.shareAsync(uri, { mimeType: 'image/png', UTI: 'public.png' });
      handed = true;
    }
  } finally {
    if (!handed) removeShareImage(uri);
  }
}
