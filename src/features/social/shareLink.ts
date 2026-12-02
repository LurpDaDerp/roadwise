/**
 * Sharing a RoadWise link (a friend invite, a shared Wrapped) so it lands as a preview card, the way a
 * shared video does: the receiving app reads the page's Open Graph tags (getroadwise.app, built from
 * `web/link-site/`) and shows its title, picture and address instead of a bare address in a sentence.
 *
 * - **iPhone:** the link goes to the sheet as a URL (`Share.share({ url })`) and the friendly line as
 *   the text beside it. The sheet shows the page's preview at its top, and Messages sends the line
 *   and the link's card; a link inside the text would stay plain text in many apps.
 * - **Android:** React Native's `Share` sends text only (`url` is iOS-only), so the line comes first
 *   and the link last, on its own line. Messages, WhatsApp, Slack, Discord and the like turn a link
 *   at the end of a message into the same card.
 * - **No link domain** (a local build: the link is `roadwise://...`): an app link has no page to
 *   preview, so both platforms send the line and the link as one text, as plain text.
 */
import { Platform, Share } from 'react-native';

export type LinkShare = {
  /** A short line in the driver's voice, with no link in it ("Add me as a friend on RoadWise."). */
  line: string;
  /** The link: `https://<link domain>/...`, or a `roadwise://` link in a build with no link domain. */
  link: string;
};

/** What goes to React Native's `Share.share` for a link (see above). */
export function linkShareContent({ line, link }: LinkShare, os: string = Platform.OS): { message: string; url?: string } {
  const web = /^https:\/\//i.test(link);
  if (web && os === 'ios') return { message: line, url: link };
  if (web) return { message: `${line}\n${link}` };
  return { message: `${line} ${link}` };
}

/** Opens the share sheet with the link. Rejects when the sheet can't open. */
export async function shareLink(share: LinkShare): Promise<void> {
  await Share.share(linkShareContent(share));
}
