package expo.modules.drivesense

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/**
 * The drive notification: the capture's foreground-service notification, and Android's Live
 * Activity (spec "The Live Activity"; ruling 6). It shows what the Live Activity shows
 * ([DriveNotificationText]): the posted limit as the title, "Speed limit 35", and as the driving
 * screen's sign (the large icon, [LimitSignBitmap]), the number in both coloured by the speeding
 * level; the drive time, the notification's chronometer counting up from the drive's start (the
 * system ticks it, so it needs no re-posts; none until the start is known); the weather line while
 * the driving screen shows its weather card; "Not driving?" while that option lasts. The live speed
 * is not on it. A tap opens the driving screen (`roadwise://drive`, as the Live Activity's tap does);
 * nothing on it is a button. Its ticker is VoiceOver's words ([DriveNotificationText.accessibility]),
 * which Android announces to TalkBack once, when the notification first appears (a capture's start
 * or restart, so mostly "Speed limit unknown"); no update alerts, so after that TalkBack reads its
 * title and text as shown ("Speed limit 35", "Not driving?"), without "over the limit": the
 * number's colour is the only sign of speeding.
 *
 * Its look: on Android 16 QPR1 and later, with Live Updates allowed for RoadWise
 * ([LiveUpdates.allowed]), it asks to be promoted to a Live Update (on the lock screen and the
 * always-on display at the top, and a status-bar chip with the limit's number alone,
 * [DriveNotificationText.chip], as the Dynamic Island shows it): the system's own colours then (a
 * promoted notification may not be colorized), with the speeding level's sign colour as its colour
 * while over the limit, else the sky accent (gold without one), as the Dynamic Island wears the
 * accent. Everywhere else it is
 * colorized in the app's sky (its middle stop, navy until the app sends its look), as the Live
 * Activity's lock-screen banner is.
 *
 * Its channel, "drive_live" ("Drive in progress"), is default importance so lock screens show it
 * in full (and so it can be promoted), with no sound, vibration or badge: it never alerts, and a
 * drive's start never peeks as a heads-up. The channel it replaced ("drive_recording", low
 * importance) is deleted. Shown immediately as a foreground service starts
 * (FOREGROUND_SERVICE_IMMEDIATE: Android 12+ may otherwise hold a location service's notification
 * back for 10 s). It exists exactly while the capture it describes runs; [DriveNotificationController]
 * decides when it is posted.
 */
object NotificationFactory {
  const val CHANNEL_ID = "drive_live"
  /** The low-importance channel this one replaced; deleted, as a channel's importance never changes in place. */
  private const val OLD_CHANNEL_ID = "drive_recording"
  const val NOTIFICATION_ID = 7302
  private const val REQUEST_OPEN = 7303

  /** The Live Activity's tap (`Copy.tapURL`): the driving screen while recording. */
  const val DRIVE_LINK = "roadwise://drive"

  /** The Live Activity's colours before the app sends its look: navy ground, gold accent. */
  private const val NAVY = 0xFF001D3D.toInt()
  private const val GOLD = 0xFFFFC300.toInt()

  /** expo-notifications' status-bar glyph (the RoadWise mark, `assets/notification-icon.png`), as the app's manifest names it. */
  private const val APP_ICON_META = "expo.modules.notifications.default_notification_icon"

  @Volatile
  private var smallIcon = 0

  /** The channels were set up in this process (once, not at every post). */
  @Volatile
  private var channelReady = false

  fun ensureChannel(context: Context) {
    if (channelReady || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager? ?: return
    try {
      if (nm.getNotificationChannel(OLD_CHANNEL_ID) != null) nm.deleteNotificationChannel(OLD_CHANNEL_ID)
    } catch (_: Exception) {
      // a channel a running service still posts on cannot go: it goes in a later process
    }
    // Created, or (when it exists) its name and description brought up to date: the system keeps
    // the driver's own settings for it.
    val channel = NotificationChannel(CHANNEL_ID, "Drive in progress", NotificationManager.IMPORTANCE_DEFAULT).apply {
      description = "The speed limit and your drive time while RoadWise records a drive"
      setSound(null, null)
      enableVibration(false)
      enableLights(false)
      setShowBadge(false)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    nm.createNotificationChannel(channel)
    channelReady = true
  }

  /** "#RRGGBB" as a colour; null for null or one that does not parse. */
  private fun color(hex: String?): Int? = hex?.let { runCatching { Color.parseColor(it) }.getOrNull() }

  /** The ground of the colorized look: the sky's middle stop, navy without one. */
  fun skyColor(d: DriveDisplay): Int = color(d.skyMid) ?: NAVY

  /** The sky accent, gold without one. */
  fun accentColor(d: DriveDisplay): Int = color(d.accent) ?: GOLD

  /** A Live Update's colour: the speeding level's sign colour while over the limit, else the accent. */
  fun promotedColor(d: DriveDisplay): Int =
    if (d.limitLevel >= 1) color(DriveNotificationText.signNumberColor(d.limitLevel)) ?: accentColor(d) else accentColor(d)

  /** The title, "Speed limit 35": its number in the speeding level's colour for the ground (the plain text colour at level 0). */
  private fun title(d: DriveDisplay, promoted: Boolean): CharSequence {
    val text = DriveNotificationText.title(d)
    val ink = color(DriveNotificationText.titleNumberColor(d.limitLevel, promoted)) ?: return text
    val range = DriveNotificationText.limitRange(d)
    return SpannableString(text).apply {
      setSpan(ForegroundColorSpan(ink), range.first, range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
  }

  /**
   * The notification showing [d] (already in its stale form when stale). [promoted]: ask for a Live
   * Update ([LiveUpdates.allowed] says whether it may). [onDismiss]: the delete intent, the driver
   * swiping it away (Android 14+ lets a foreground service's notification go).
   */
  fun build(context: Context, d: DriveDisplay, promoted: Boolean, onDismiss: PendingIntent?): Notification {
    ensureChannel(context)
    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(smallIcon(context))
      .setContentTitle(title(d, promoted))
      .setTicker(DriveNotificationText.accessibility(d))
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
    // The drive time: the system's chronometer, counting up from the drive's start.
    val startedAt = d.startedAt
    if (startedAt != null) {
      builder.setShowWhen(true).setUsesChronometer(true).setWhen(startedAt)
    } else {
      builder.setShowWhen(false)
    }
    DriveNotificationText.text(d)?.let { builder.setContentText(it) }
    val signInk = color(DriveNotificationText.signNumberColor(d.limitLevel)) ?: Color.BLACK
    LimitSignBitmap.of(context, DriveNotificationText.number(d.limit), d.unit, signInk)?.let { builder.setLargeIcon(it) }
    DriveNotificationText.bigText(d)?.let { builder.setStyle(NotificationCompat.BigTextStyle().bigText(it)) }
    if (promoted) {
      builder
        .setRequestPromotedOngoing(true)
        .setShortCriticalText(DriveNotificationText.chip(d))
        .setColor(promotedColor(d))
    } else {
      // A foreground service's notification may be colorized: it wears the app's sky.
      builder.setColor(skyColor(d)).setColorized(true)
    }
    openDriveIntent(context)?.let { builder.setContentIntent(it) }
    onDismiss?.let { builder.setDeleteIntent(it) }
    return builder.build()
  }

  /** The RoadWise mark the app's other notifications use; the module's own glyph if the app names none. */
  fun smallIcon(context: Context): Int {
    if (smallIcon != 0) return smallIcon
    val fromApp = try {
      val pm = context.packageManager
      val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        pm.getApplicationInfo(context.packageName, PackageManager.ApplicationInfoFlags.of(PackageManager.GET_META_DATA.toLong()))
      } else {
        @Suppress("DEPRECATION")
        pm.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
      }
      info.metaData?.getInt(APP_ICON_META, 0) ?: 0
    } catch (_: Exception) {
      0
    }
    smallIcon = if (fromApp != 0) fromApp else R.drawable.ic_drive_notification
    return smallIcon
  }

  /** `roadwise://drive` in RoadWise itself (the router opens the driving screen); the launcher's intent if nothing takes it. */
  private fun openDriveIntent(context: Context): PendingIntent? {
    val drive = Intent(Intent.ACTION_VIEW, Uri.parse(DRIVE_LINK)).setPackage(context.packageName)
    val intent = if (drive.resolveActivity(context.packageManager) != null) {
      drive
    } else {
      context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    }
    intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
    return PendingIntent.getActivity(
      context,
      REQUEST_OPEN,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }
}

/**
 * Whether the drive notification may be a Live Update: Android 16 QPR1 (API 36.1) or later, where
 * promoted notifications reached phones, and RoadWise allowed to post them (Settings › Apps ›
 * RoadWise › Notifications › Live updates; `POST_PROMOTED_NOTIFICATIONS` is declared, so it starts
 * allowed). Read at every post, so a change in Settings shows with the next update.
 */
object LiveUpdates {
  /** Android 16 (BAKLAVA). */
  private const val API_36 = 36

  /** API 36.1 as `Build.VERSION.SDK_INT_FULL` writes it (major × 100 000 + minor). */
  const val SDK_INT_FULL_36_1 = 36 * 100_000 + 1

  fun supported(): Boolean = Build.VERSION.SDK_INT > API_36 || (Build.VERSION.SDK_INT == API_36 && sdkIntFull() >= SDK_INT_FULL_36_1)

  @RequiresApi(API_36)
  private fun sdkIntFull(): Int = Build.VERSION.SDK_INT_FULL

  fun allowed(context: Context): Boolean {
    if (!supported()) return false
    return try {
      NotificationManagerCompat.from(context).canPostPromotedNotifications()
    } catch (_: Exception) {
      false
    }
  }
}
