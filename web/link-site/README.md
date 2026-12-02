# getroadwise.app

RoadWise's website, hosted on Vercel (project `getroadwise`), DNS at Cloudflare: the landing page,
Support, Delete your account, the Privacy Policy, the Terms of Service, and the share-link pages
for a shared monthly Wrapped (`https://getroadwise.app/w/<id>`) and a friend invite
(`https://getroadwise.app/f/<code>`).

```
npm run site:build    # builds web/site-dist/ (git-ignored)
npm run site:deploy   # builds, then `vercel deploy --prod` from web/site-dist/
```

The deploy refuses to run unless `web/site-dist/.vercel/project.json` links the folder to the
project `getroadwise`. That link lives in the git-ignored build folder, so on a fresh clone,
another machine or after the folder is deleted, run `vercel link --project getroadwise` in
`web/site-dist/` once (the build keeps `.vercel/`). Without the check, `vercel deploy --yes` in an
unlinked folder would quietly create a new project named after it.

`scripts/build-site.js` assembles it:

- Everything in this folder is copied as it is, except `_pages/`, `site.json`, this README and the
  two association files.
- `_pages/*.html` are page bodies with a comment header (`title`, `description`, and `hero: true`
  or `heading` / `intro`); each becomes `<name>/index.html` in the shared layout (sky header, footer).
  `{{stores}}` becomes the App Store QR code and link (and a Google Play button once it is live),
  or "Coming soon" until there is a store id.
- `/privacy` and `/terms` come from the local legal drafts in `legal/` (git-ignored), through the
  app's own Markdown parser, so the site says what the app says. Run `npm run legal:sync` and
  `npm run site:deploy` together after any legal change.
- Link previews: every page has Open Graph and Twitter card tags, so a link to it shows as a card
  (title, description, picture) in Messages, WhatsApp, Slack, Discord and the like. The site's pages
  use `og/home.png`; the share pages get theirs at their `<!-- meta -->` line (`SHARE_PAGES` in the
  build script): `og/wrapped.png` and `og/friend.png`. The three 1200 × 630 pictures are drawn by
  `python scripts/make-og-images.py` (Pillow, as `make-app-icons.py`); run it after changing their
  words, the sky colours or the icon, and commit the PNGs. The cards are the same for every link of a
  kind: a crawler runs no script, and a shared Wrapped or invite is for signed-in drivers only, so no
  name or number goes in a preview. The share pages leave out `og:url` (one page answers every id).
  Messaging apps keep a preview they have fetched, so a changed picture shows on new links first.
- `vercel.json` (written by the build): clean URLs, `/w/<id>` answered by `w/index.html` and
  `/f/<code>` by `f/index.html`,
  `www.getroadwise.app` redirected to the apex, the association files served as
  `application/json`, and a strict Content-Security-Policy (nothing loads from another host: the
  fonts are self-hosted, `fonts/OFL.txt`).
- `robots.txt` (written by the build) blocks nothing and names `sitemap.xml`. The share pages keep
  themselves out of search with their own `noindex` tag, which a crawler can read only if it may
  fetch the page.

## site.json (nothing in it is secret)

| Key | What it turns on |
|---|---|
| `appleTeamId` | The 10-character Apple Developer team ID: writes `/.well-known/apple-app-site-association`, so iOS opens `/w/*` and `/f/*` links in RoadWise |
| `appStoreId` | The numeric App Store id: the App Store QR code and link, and the share pages' "Get RoadWise". `app-store-qr.svg` encodes the listing URL, so regenerate it if the id ever changes |
| `playStoreLive` | `true` once the Google Play listing is public: the Google Play button |
| `androidCertSha256` | The Play app signing key's and the upload key's SHA-256 (`AB:CD:...`, 32 pairs): writes `/.well-known/assetlinks.json`, so Android opens the app's verified share links in RoadWise |

An association file is left out until its value exists: one with a placeholder would point the
links at no app. Until then a share link opens the web page, whose "Open in RoadWise" button opens
`roadwise://w/<id>` (or `roadwise://f/<code>`).

Where the values are: team ID at developer.apple.com › Membership details; App Store id in App
Store Connect › the app › App Information › Apple ID; the Android fingerprints in Play Console ›
Test and release › Setup › App signing (both "App signing key certificate" and "Upload key
certificate"; the upload key also shows in `eas credentials -p android`).

## Checking the links

- iPhone, with a build made after `appleTeamId` was deployed: open `https://getroadwise.app/w/<id>`
  from Notes or Messages; it opens the Wrapped in RoadWise. Apple's CDN can take up to a day to
  pick up a changed association file.
- Android: `adb shell pm get-app-links com.lurp.safedrive` shows the domain as `verified`
  (`adb shell pm verify-app-links --re-verify com.lurp.safedrive` asks again).
- Previews: paste a `/w/<id>` or `/f/<code>` link into Messages (or check it with a link-preview
  tool such as the Facebook Sharing Debugger or the opengraph.xyz checker); it shows the card.

## DNS (Cloudflare, DNS only, never proxied)

| Type | Name | Target |
|---|---|---|
| CNAME | `@` | `6a1c84a26decd35d.vercel-dns-017.com` |
| CNAME | `www` | `6a1c84a26decd35d.vercel-dns-017.com` |

`vercel domains verify getroadwise.app` checks them.
