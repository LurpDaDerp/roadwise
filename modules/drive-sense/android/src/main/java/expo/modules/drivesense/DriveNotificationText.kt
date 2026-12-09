package expo.modules.drivesense

/**
 * The words on the drive notification, from a [DriveDisplay] (pure: no Android type, so the JVM
 * tests hold them). They are the Live Activity's (targets/live-drive-widget: `Format`, `Copy`) laid
 * out in a notification's lines:
 * - title: the posted limit, "Speed limit 35" ("Speed limit -" when unknown; the sign itself is the
 *   large icon); its number wears the speeding level's colour ([limitRange], [titleNumberColor]);
 * - the drive time: the notification's own chronometer from [DriveDisplay.startedAt], which the
 *   system ticks (NotificationFactory sets it; no words here);
 * - text: the weather line (its symbol and title, "🌧️ Heavy rain") while the driving screen shows
 *   its weather card, then "Not driving?" while that option lasts: one line joined by " · "
 *   collapsed, one per line expanded ([bigText]); no text when neither shows;
 * - the status-bar chip of a Live Update ([chip]): the limit's number alone, "35" ("-" unknown), as
 *   the Dynamic Island shows it;
 * - the ticker ([accessibility]): VoiceOver's words, "Speed limit 35, over the limit. Heavy rain.
 *   Not driving?". Android announces a ticker to TalkBack only as a notification first appears
 *   (updates never alert), so TalkBack hears it once per capture; in the shade it reads the title
 *   and text.
 * The live speed is not on it. Nothing about scores or problem spots appears on it.
 */
object DriveNotificationText {
  /** No update for this long means the app is gone: the notification then shows [DriveDisplay.stale] (LiveDriveController.STALE_AFTER_S). */
  const val STALE_AFTER_MS = 120_000L

  /** The driving screen's own hint (`hudCopy.notDriving`). */
  const val NOT_DRIVING = "Not driving?"

  /** The title's words before the limit's number. */
  const val LIMIT_PREFIX = "Speed limit "

  /** "35", or "-" when unknown (the widget's `Format.speed`; limits are never negative). */
  fun number(v: Double?): String {
    if (v == null || !v.isFinite()) return "-"
    return Math.round(v).toString()
  }

  /** "Speed limit 35" / "Speed limit -". */
  fun title(d: DriveDisplay): String = "$LIMIT_PREFIX${number(d.limit)}"

  /** Where the number sits in [title]: the span the speeding level colours. */
  fun limitRange(d: DriveDisplay): IntRange = LIMIT_PREFIX.length until title(d).length

  /**
   * The limit number's colour on the white sign (the large icon, and a Live Update's colours) for
   * a speeding level: 0 at or under the limit (or unknown) black, 1 over it amber, 2 past the
   * speeding line orange, 3 well past it red.
   */
  fun signNumberColor(level: Int): String = when (level) {
    1 -> "#B88300"
    2 -> "#E8590C"
    3 -> "#D7263D"
    else -> "#000000"
  }

  /** The limit number's colour on a dark ground (the sky): null at level 0 (the plain text colour). */
  fun darkNumberColor(level: Int): String? = when (level) {
    1 -> "#FFC300"
    2 -> "#FF9A45"
    3 -> "#FF4D4D"
    else -> null
  }

  /**
   * The colour of the title's number: none at level 0; the sign's colours when [promoted] (the
   * system's ground, light or dark), the dark ground's when colorized in the sky.
   */
  fun titleNumberColor(level: Int, promoted: Boolean): String? = when {
    level !in 1..3 -> null
    promoted -> signNumberColor(level)
    else -> darkNumberColor(level)
  }

  /** "🌧️ Heavy rain" while the driving screen shows its weather card; null otherwise. */
  fun weatherLine(d: DriveDisplay): String? {
    val kind = d.weatherKind ?: return null
    val text = d.weatherText ?: return null
    return "${WeatherSymbol.of(kind)} $text"
  }

  fun lines(d: DriveDisplay): List<String> = listOfNotNull(
    weatherLine(d),
    if (d.notDrivingAvailable) NOT_DRIVING else null
  )

  /** The collapsed line; null when there is nothing to show (no content text then). */
  fun text(d: DriveDisplay): String? = lines(d).takeIf { it.isNotEmpty() }?.joinToString(" · ")

  /** The expanded lines, one per line; null with fewer than 2 (no expanded style then). */
  fun bigText(d: DriveDisplay): String? = lines(d).takeIf { it.size > 1 }?.joinToString("\n")

  /** The Live Update chip: the limit's number alone, "35" or "-". */
  fun chip(d: DriveDisplay): String = number(d.limit)

  /** VoiceOver's limit label (`Format.limitLabel`), with ", over the limit" at a speeding level of 1 or more. */
  fun limitLabel(d: DriveDisplay): String {
    val label = if (d.limit == null) "Speed limit unknown" else "Speed limit ${number(d.limit)}"
    return label + if (d.limitLevel >= 1) ", over the limit" else ""
  }

  /** The ticker, VoiceOver's words: the limit label, the weather line as its words and the hint (announced once, as the notification first appears). */
  fun accessibility(d: DriveDisplay): String = listOfNotNull(
    limitLabel(d),
    d.weatherText?.takeIf { d.weatherKind != null },
    if (d.notDrivingAvailable) NOT_DRIVING else null
  ).joinToString(". ")

  /**
   * Everything the posted notification shows, as one string: an update whose key equals the posted
   * one is not posted again (an unchanged keepalive only re-arms the stale timer). [promoted]: drawn
   * as a Live Update (its colours and chip differ). The drive time ticks by itself, so only its
   * start is in it.
   */
  fun key(d: DriveDisplay, promoted: Boolean): String = listOf(
    title(d),
    d.unit,
    d.limitLevel.toString(),
    d.startedAt?.toString() ?: "",
    weatherLine(d) ?: "",
    d.notDrivingAvailable.toString(),
    d.skyMid ?: "",
    d.accent ?: "",
    promoted.toString()
  ).joinToString("|")
}
