import type { ConfigContext, ExpoConfig } from 'expo/config';

// The app's tsconfig carries no Node types: local shapes, as the repo's other Node reads do.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- config runs in Node only
const fs = require('node:fs') as { existsSync(file: string): boolean };

const EAS_PROJECT_ID = 'eb9c484d-45ef-4125-b146-3132b49af806';

/**
 * FCM, for server pushes (Task 18, round 1 ruling): the EAS file variable, else a local
 * `google-services.json` beside this file (git-ignored, never committed), else nothing. Without
 * one, Android builds still work and Android push stays off until Firebase is set up.
 */
export function googleServicesFile(
  projectRoot: string,
  env: Record<string, string | undefined> = process.env,
  exists: (file: string) => boolean = (file) => fs.existsSync(file)
): string | undefined {
  const fromEnv = env.GOOGLE_SERVICES_JSON;
  if (fromEnv) return fromEnv;
  const local = `${projectRoot.replace(/[\\/]+$/, '')}/google-services.json`;
  return exists(local) ? './google-services.json' : undefined;
}

/**
 * The permission strings, in plain words. Location measures the drive and reads the rough area for
 * the weather; Motion & Fitness tells driving from parking and walking away (iOS: drives start and
 * end on their own with it); Bluetooth links DashPal and lets "Are you driving?" know Bluetooth is on.
 */
export const PERMISSION_COPY = {
  location: 'RoadWise measures speed and distance on your drives and checks the local weather.',
  motion: "RoadWise uses motion to tell when you're driving and when you've parked and walked away.",
  camera: "RoadWise uses the camera only to scan your friends' QR codes. Nothing is recorded.",
  bluetooth:
    "RoadWise connects to your DashPal dashcam over Bluetooth to play its alerts and add its events to your drives. It also checks that Bluetooth is on before asking whether you're driving.",
  photosAdd: 'RoadWise saves the picture you share to your photo library when you choose Save Image.',
} as const;

/**
 * The iOS "Always" string: drives start and record on their own (the drive detector in
 * modules/drive-sense). Asked once, from While Using, at onboarding (`DriveDetect.requestAlways`).
 */
export const ALWAYS_LOCATION_COPY =
  'RoadWise notices when you start driving and records the drive, even when the app is closed. Your location is never sold.';

/** `{ [key]: value }`, or nothing when the value is undefined (the key is left out entirely). */
function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]?: V });
}

/** A bare host name: `HOST_RE` in `src/lib/linkDomain.ts` (this file can't use the app's alias). */
export const LINK_HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * The web domain of RoadWise's share links (a shared monthly Wrapped's `https://<domain>/w/<id>`),
 * from `ROADWISE_LINK_DOMAIN`: a bare host name, or nothing when unset or blank (any other value
 * fails the config). Every EAS build profile sets getroadwise.app (`eas.json`).
 * When set, the app reads it as `extra.linkDomain` (`src/lib/linkDomain.ts`) and both phones open
 * those links in the app: iOS through `applinks:<domain>` (with
 * `web/link-site/.well-known/apple-app-site-association` served at the domain's root), Android
 * through a verified App Link (`androidAppLinks`, with `web/link-site/.well-known/assetlinks.json`).
 * It changes the native fingerprint: a new build.
 */
export function linkDomainFrom(env: Record<string, string | undefined> = process.env): string | undefined {
  const raw = env.ROADWISE_LINK_DOMAIN?.trim().toLowerCase();
  if (!raw) return undefined;
  // The same rule the app reads it with (`asLinkDomain`): a malformed value fails the build instead
  // of shipping a broken applinks entry the app then ignores.
  if (!LINK_HOST_RE.test(raw)) throw new Error(`ROADWISE_LINK_DOMAIN must be a bare host name like roadwise.app (no scheme, port or path), got "${raw}"`);
  return raw;
}

/**
 * Android's counterpart of `applinks:<domain>`: `https://<domain>/w/...` opens RoadWise (the same
 * `/w/*` paths the apple-app-site-association names), verified (`autoVerify`) against the
 * domain's `/.well-known/assetlinks.json`, so Android opens the app without asking which app to use.
 * None without a link domain.
 */
export function androidAppLinks(linkDomain: string | undefined) {
  if (linkDomain === undefined) return undefined;
  return [
    {
      action: 'VIEW',
      autoVerify: true,
      data: [{ scheme: 'https', host: linkDomain, pathPrefix: '/w/' }],
      category: ['BROWSABLE', 'DEFAULT'],
    },
  ];
}

/**
 * The runtime version. Builds and EAS Update always use the fingerprint policy (see below). The
 * local dev server (`expo start`; metro.config.js sets ROADWISE_DEV_SERVER) serves a fixed label
 * instead: the dev server works the fingerprint out again on every manifest request,
 * about 5 s here and longer when cold, and the dev client gives each request only 10 s, so phones
 * timed out with "Couldn't connect". A development build ignores a dev server's runtime version, and
 * an update published by mistake with the label reaches no binary.
 */
export function runtimeVersionFor(
  env: Record<string, string | undefined> = process.env
): ExpoConfig['runtimeVersion'] {
  return env.ROADWISE_DEV_SERVER === '1' ? 'dev-server' : { policy: 'fingerprint' };
}

export default ({ config, projectRoot }: ConfigContext): ExpoConfig => {
  const linkDomain = linkDomainFrom();
  return {
    ...config,
    name: 'RoadWise',
    slug: 'SafeDriveApp',
    scheme: 'roadwise',
    version: '2.0.1',
    // Not locked at the app level: the root Stack pins every screen to portrait and only the drive
    // HUD route opts into landscape, for a phone mounted sideways on the dash (plan rev1: I17).
    orientation: 'default',
    icon: './assets/icon.png',
    userInterfaceStyle: 'automatic',
    updates: { url: `https://u.expo.dev/${EAS_PROJECT_ID}` },
    // The fingerprint of the native project, not the app version (C0 round 1, review-C0 C0-I1): the row
    // contract changes with native code, and under appVersion a later OTA from an older commit could
    // reach a new binary whose rows the old bundle's parser rejects. Each native state
    // is its own runtime, so an update only ever reaches binaries built from the same native code.
    runtimeVersion: runtimeVersionFor(),
    ios: {
      bundleIdentifier: 'com.lurp.safedrive',
      supportsTablet: false,
      usesAppleSignIn: true,
      config: { usesNonExemptEncryption: false },
      // Drives start on their own with "Always" and record in the background (the `location`
      // background mode, from expo-location below; a Start-card drive keeps recording on "While
      // Using"); alerts play with the screen locked (`audio`, from expo-audio). The usage strings are
      // set by the plugins below.
      infoPlist: {
        ITSAppUsesNonExemptEncryption: false,
        // iPhone only, on the App Store too: an iPhone-only build (supportsTablet false) still installs
        // on an iPad in its iPhone mode, so the build also requires telephony, which no iPad has.
        // RoadWise does use it: the emergency panel dials through the phone (tel: links). arm64 is the
        // template's own entry, kept.
        UIRequiredDeviceCapabilities: ['arm64', 'telephony'],
        // The Live Activity / Dynamic Island for a drive in progress (modules/live-drive +
        // targets/live-drive-widget), started locally or by RoadWise's push-to-start.
        NSSupportsLiveActivities: true,
        // The larger update budget iOS grants a Live Activity that updates often (while RoadWise is
        // behind or the screen is off, a new speed at most every 5 s and other changes within a
        // second; in front, only the minute keepalive: src/drive/display.ts); the driver can turn it
        // off in Settings › RoadWise › Live Activities › More Frequent Updates.
        NSSupportsLiveActivitiesFrequentUpdates: true,
        // The DashPal dashcam (react-native-ble-manager, no config plugin: its plugin can add
        // location permissions with a maxSdkVersion that would break drive location on Android 12+).
        // The usage string is shown only to a driver who sets up a DashPal (the BLE manager is never
        // created otherwise); `bluetooth-central` keeps the link and state restoration while the app
        // is in the background. expo-location and expo-audio append `location` and `audio` to this
        // list (both dedupe).
        NSBluetoothAlwaysUsageDescription: PERMISSION_COPY.bluetooth,
        UIBackgroundModes: ['bluetooth-central'],
        // Save Image in the share sheet of the drive card and the Wrapped card writes the PNG to
        // Photos, and iOS ends an app that does that without this string. Add-only: no screen reads
        // the photo library, so there is no NSPhotoLibraryUsageDescription.
        NSPhotoLibraryAddUsageDescription: PERMISSION_COPY.photosAdd,
        // The driving screen's navigation button finds the navigation apps installed with
        // canOpenURL, which answers false for any scheme not listed here. Exactly the iOS schemes of
        // src/features/navigation/catalog.ts, in order (src/features/navigation/__tests__/apps.test.ts holds them equal).
        LSApplicationQueriesSchemes: ['maps', 'comgooglemaps', 'waze', 'here-route', 'com.sygic.aura', 'tomtomgo', 'magicearth', 'osmandmaps', 'om', 'mapquest', 'yandexnavi'],
      },
      // Signing for the widget extension target (@bacons/apple-targets reads it). Set
      // EXPO_APPLE_TEAM_ID (EAS: an environment variable) or replace it with the team ID from Xcode.
      ...optional('appleTeamId', process.env.EXPO_APPLE_TEAM_ID),
      // A shared Wrapped's https link opens the app (universal links), only once a link domain is set.
      ...optional('associatedDomains', linkDomain === undefined ? undefined : [`applinks:${linkDomain}`]),
      // The base entitlements; the plugins and the keys above (Sign in with Apple, push, associated
      // domains) add theirs on top. Time Sensitive lets the "drive started" note
      // (modules/drive-sense/ios/DriveNotifier.swift) through a Focus, Scheduled Summary or Reduce
      // Interruptions. EAS Build turns the capability on for the App ID.
      entitlements: { 'com.apple.developer.usernotifications.time-sensitive': true },
      // The app's privacy manifest: the "required reason" APIs drive-sense's Swift calls
      // (UserDefaults.standard in CaptureController, DetectStateRecord and DriveDetectAccess, read and
      // written by this app only; ProcessInfo.systemUptime in TimeBase, to time events within the
      // app). The row journal reads no file timestamps or disk space. App Store
      // Connect rejects an upload without them (ITMS-91053). app/__tests__/app-config.test.ts holds
      // this list to the APIs the Swift sources use.
      privacyManifests: {
        NSPrivacyAccessedAPITypes: [
          { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] },
          { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime', NSPrivacyAccessedAPITypeReasons: ['35F9.1'] },
        ],
      },
    },
    android: {
      package: 'com.lurp.safedrive',
      // A driver's whole local record — `roadwise.db` and the raw second-by-second traces beside it
      // — lives in the app's files directory, which Android auto-backup and `adb backup` would
      // otherwise copy off the device (security review I-4), and it survives the uninstall and the
      // in-app delete that are supposed to be final. Nothing this app stores locally is worth restoring: every synced drive
      // comes back from the server on the next sign-in. Android 12+ moves app data to a new phone
      // whatever allowBackup says: plugins/withAndroidNoDataExtraction.js excludes everything there too.
      allowBackup: false,
      // Android's maps need a Google Maps key at build time. Without one Google's SDK would end the app
      // on the first map, so the JS reads the same variable (src/features/settings/maps.ts
      // googleMapKeyMissing) and that build shows no maps at all: every map falls back to its no-map
      // state. iOS uses Apple Maps and needs no key.
      // Left out when unset or empty, so a local `.env` with a blank key and an EAS build with no key
      // produce the same config — and the same fingerprint runtime version.
      ...optional(
        'config',
        process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_KEY
          ? { googleMaps: { apiKey: process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_KEY } }
          : undefined
      ),
      // The logo split in two (scripts/make-app-icons.py): the mark on transparent over the logo's navy gradient.
      // Android 13+ themed icons: the same mark as a white glyph on transparent, in the same place.
      adaptiveIcon: {
        foregroundImage: './assets/adaptive-icon.png',
        backgroundImage: './assets/adaptive-icon-background.png',
        monochromeImage: './assets/adaptive-icon-monochrome.png',
        backgroundColor: '#000814',
      },
      // A shared Wrapped's https link opens the app (a verified App Link), only once a link domain is set.
      ...optional('intentFilters', androidAppLinks(linkDomain)),
      // Left out when there is no FCM credential: see `googleServicesFile` above.
      ...optional('googleServicesFile', googleServicesFile(projectRoot)),
      // Bluetooth (DashPal): BLUETOOTH_SCAN (neverForLocation) on Android 12+ and BLUETOOTH_ADMIN
      // (maxSdkVersion 30) below come from plugins/withAndroidBluetoothScan.js (react-native-ble-manager's
      // own manifest never reaches the build); BLUETOOTH_CONNECT and BLUETOOTH (maxSdkVersion 30) from
      // the drive-sense module manifest. The DashPal link service (connectedDevice, with FOREGROUND_SERVICE_CONNECTED_DEVICE,
      // both in the drive-sense module manifest) keeps the process alive while a DashPal is paired, so
      // the phone plays the dashcam's alerts in the background; the drive's location service does so
      // during a drive.
      permissions: ['android.permission.POST_NOTIFICATIONS', 'android.permission.VIBRATE'],
      // Background ("all the time") location is declared by drive-sense's manifest for automatic
      // drives (asked for only through DriveDetect.requestAlways), so it is not blocked here. The
      // camera never records sound. expo-screen-capture (the DashPal aiming
      // picture kept out of screenshots, FLAG_SECURE) declares photo access for a screenshot
      // listener RoadWise never adds: blocked. Its DETECT_SCREEN_CAPTURE stays (an install-time
      // permission its Android 14 callback needs). Shared storage (Android 12 and older, declared by
      // expo-file-system, expo-image and expo-screen-capture) is blocked too: the data export goes
      // to the app's cache or a folder the driver picks (the system picker needs no permission).
      // Drawing over other apps (React Native's template declares it) is never used. Media playback
      // as a foreground service is expo-audio's lock-screen controls, never started: alerts play in
      // the background on the drive's and the DashPal link's services
      // (plugins/withAndroidNoMediaPlaybackService.js removes the service itself).
      blockedPermissions: [
        'android.permission.RECORD_AUDIO',
        'android.permission.READ_MEDIA_IMAGES',
        'android.permission.READ_EXTERNAL_STORAGE',
        'android.permission.WRITE_EXTERNAL_STORAGE',
        'android.permission.SYSTEM_ALERT_WINDOW',
        'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
      ],
    },
    extra: { eas: { projectId: EAS_PROJECT_ID }, ...optional('linkDomain', linkDomain) },
    plugins: [
      'expo-router',
      'expo-apple-authentication',
      // Android: its backup rules (which copy every other preference to a new phone) are off;
      // plugins/withAndroidNoDataExtraction.js keeps everything on the phone instead.
      ['expo-secure-store', { configureAndroidBackup: false }],
      'expo-sqlite',
      // Alerts must sound with the screen locked (plan R14): background playback adds the iOS
      // `audio` background mode. The app never records, so no microphone prompt and no
      // RECORD_AUDIO permission.
      ['expo-audio', { microphonePermission: false, recordAudioAndroid: false, enableBackgroundPlayback: true }],
      // The Android status-bar icon: the app mark as a white glyph on transparent (96 x 96), tinted
      // school-bus yellow in the shade.
      ['expo-notifications', { icon: './assets/notification-icon.png', color: '#FFC300' }],
      'expo-font',
      'expo-web-browser',
      [
        'expo-location',
        {
          locationWhenInUsePermission: PERMISSION_COPY.location,
          // iOS: "Always" lets drives start on their own; Start drive needs "While Using" only.
          locationAlwaysAndWhenInUsePermission: ALWAYS_LOCATION_COPY,
          locationAlwaysPermission: ALWAYS_LOCATION_COPY,
          motionUsagePermission: PERMISSION_COPY.motion,
          // iOS: a drive records in the background (on its own with Always, from Start with While Using).
          isIosBackgroundLocationEnabled: true,
          // Android: automatic drives need "Allow all the time" (the drive detector's wakes start its
          // location service from the background); the Start card needs While Using.
          isAndroidBackgroundLocationEnabled: true,
          // Android keeps a started drive running through its location foreground service.
          isAndroidForegroundServiceEnabled: true,
          isAndroidMotionActivityEnabled: true,
        },
      ],
      // QR codes: friend codes only. No microphone, on either platform.
      [
        'expo-camera',
        { cameraPermission: PERMISSION_COPY.camera, microphonePermission: false, recordAudioAndroid: false },
      ],
      ['expo-splash-screen', { image: './assets/splash.png', imageWidth: 160, resizeMode: 'contain', backgroundColor: '#000814' }],
      // Apple extension targets from /targets: the Live Activity widget (targets/live-drive-widget).
      '@bacons/apple-targets',
      // Android only (plugins/): nothing is backed up or moved to a new phone; no unused
      // media-playback service; DashPal's Bluetooth scan permissions.
      './plugins/withAndroidNoDataExtraction',
      './plugins/withAndroidNoMediaPlaybackService',
      './plugins/withAndroidBluetoothScan',
    ],
    experiments: { typedRoutes: true },
  };
};
