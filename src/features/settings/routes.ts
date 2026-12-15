import type { Href } from 'expo-router';

/** Where the settings screens live — the one module for these routes. */
export const SETTINGS_HREFS = {
  root: '/settings' as Href,
  account: '/settings/account' as Href,
  alerts: '/settings/alerts' as Href,
  notifications: '/settings/notifications' as Href,
  privacyZones: '/settings/privacy-zones' as Href,
  places: '/settings/places' as Href,
  emergency: '/settings/emergency' as Href,
  car: '/settings/car' as Href,
  autoDrives: '/settings/auto-drives' as Href,
  heatmap: '/heatmap' as Href,
  deleteAccount: '/settings/delete-account' as Href,
  blocked: '/settings/blocked' as Href,
  permissions: '/settings/permissions' as Href,
  dashcam: '/settings/dashcam' as Href,
  permit: '/settings/permit' as Href,
  practiceDrives: '/settings/practice-drives' as Href,
  howScoresWork: '/how-scores-work' as Href,
} as const;
