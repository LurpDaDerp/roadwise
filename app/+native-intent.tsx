import { Platform } from 'react-native';

import { linkDomain } from '@/lib/linkDomain';

/**
 * Every link the OS hands the app passes through here first. Only the app's own link shapes go
 * through: a friend link (`add/`), a drive summary (`drives/`), the driving screen
 * (`roadwise://drive`, which the Live Activity and the widget open, and only that exact link), a
 * shared monthly Wrapped (`w/<id>`, a trailing slash, query or fragment dropped), a friend invite
 * (`f/<code>`, the same), and the Wrapped archive or one month of it (`wrapped`,
 * `wrapped/YYYY-MM`); anything else (any `dashpal` path, a `drive` link with parameters) opens
 * Home. A web link opens the app only as a shared Wrapped or a friend invite:
 * `https://<link domain>/w/<id>` or `https://<link domain>/f/<code>` on the one configured link
 * domain (`@/lib/linkDomain`; getroadwise.app in every EAS build).
 * Nothing a link can open starts a drive (plan §1.4): the driving screen only shows a drive
 * already recording. The dev client's launcher links pass untouched in development builds only.
 * On Android, Apple's web sign-in comes back on `roadwise://auth-callback`: while the app runs that
 * link moves nothing (the sign-in screen is waiting for it and makes the session itself); one that
 * cold-starts the app opens Home like any other.
 *
 * A segment holds no backslash: the router's URL parser reads one as a slash and then resolves
 * `..`, so `add/..\settings` would open any route. No RoadWise link has one.
 */
const ALLOWED = /^(add\/[^/?#\\]+|drives(\/[^/?#\\]+)?)([?#].*)?$|^drive$|^wrapped(\/\d{4}-(0[1-9]|1[0-2]))?$/;
/**
 * A shared Wrapped: `w/<id>`, then at most a trailing slash and a query or fragment (apps add
 * tracking parameters to tapped links). The route is built from the id alone, so those are dropped.
 * The same shape as `parseWrappedLink` (`@/features/social/links`).
 */
const SCHEME_WRAPPED = /^w\/([A-Za-z0-9]{12})\/?(?:[?#].*)?$/;
/** A shared Wrapped on the web: https only, the host checked against the link domain apart. */
const WEB_WRAPPED = /^https:\/\/([^/?#]+)\/w\/([A-Za-z0-9]{12})\/?(?:[?#].*)?$/i;
/**
 * A friend invite: `f/<code>`, then at most a trailing slash and a query or fragment, as for a
 * shared Wrapped. The same shape as `parseFriendInviteLink` (`@/features/social/links`).
 */
const SCHEME_INVITE = /^f\/([A-Za-z0-9]{10})\/?(?:[?#].*)?$/;
/** A friend invite on the web: https only, the host checked against the link domain apart. */
const WEB_INVITE = /^https:\/\/([^/?#]+)\/f\/([A-Za-z0-9]{10})\/?(?:[?#].*)?$/i;

/** The dev client's own launcher link, matched from the start so no other link can borrow it. */
const DEV_CLIENT = /^exp\+[a-z0-9.+-]+:\/\/expo-development-client(\/|\?|#|$)/i;

/** `roadwise://add/maya`, `roadwise:///add/maya`, `/add/maya` → `add/maya`. */
function appPath(path: string): string {
  return path.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^\/+/, '');
}

/** Apple's web sign-in coming back (Android): `roadwise://auth-callback`, with its query or fragment. */
const AUTH_CALLBACK = /^auth-callback\/?([?#].*)?$/;

export async function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): Promise<string> {
  try {
    // An empty answer is a link expo-router leaves alone.
    if (Platform.OS === 'android' && !initial && AUTH_CALLBACK.test(appPath(path))) return '';
    // A development build's launcher links (`exp+<scheme>://expo-development-client/...`) are not
    // app routes; leave them to the dev client. A release build sends them through the allowlist.
    if (__DEV__ && DEV_CLIENT.test(path)) return path;
    // A web link is one of the app's own only as a shared Wrapped or a friend invite on the link domain.
    if (/^https?:/i.test(path)) {
      const domain = linkDomain();
      const web = WEB_WRAPPED.exec(path);
      if (web && domain !== null && web[1]!.toLowerCase() === domain) return `/w/${web[2]!}`;
      const invite = WEB_INVITE.exec(path);
      if (invite && domain !== null && invite[1]!.toLowerCase() === domain) return `/f/${invite[2]!}`;
      return '/';
    }
    const p = appPath(path);
    const shared = SCHEME_WRAPPED.exec(p);
    if (shared) return `/w/${shared[1]!}`;
    const invite = SCHEME_INVITE.exec(p);
    if (invite) return `/f/${invite[1]!}`;
    return ALLOWED.test(p) ? `/${p}` : '/';
  } catch {
    return '/';
  }
}
