// The Live Activity / Dynamic Island for a drive in progress (plan §3.10). The lock screen: the
// drive time (white, a timer iOS draws and ticks itself, so it needs no updates) and the speed limit
// in the driving screen's sign style (the US SPEED LIMIT plate in mph, the round red-ringed sign in
// km/h), its number coloured by how far over the limit the car is (black, amber, orange, red: the
// `limitLevel` step, which changes only when the car crosses a line), the driving screen's
// dangerous-weather line when it has one, and "Not driving?" while that option is available. The
// island shows only the limit: its number alone, large, white or in the step's colour (amber,
// orange, red), with no sign, no speed and no drive time: compact = the number on the trailing side
// only; minimal = the number; expanded = the number with "Speed limit" under it, and the weather
// line and the hint below. The lock screen wears the app's sky (navy until the app sends it), the
// island's keyline the sky accent (gold without one). A tap opens the driving screen; nothing else
// is interactive.
import ActivityKit
import SwiftUI
import WidgetKit

@main
struct LiveDriveWidgetBundle: WidgetBundle {
  var body: some Widget {
    LiveDriveActivityWidget()
  }
}

enum Palette {
  static let navy = Color(red: 0 / 255, green: 29 / 255, blue: 61 / 255) // #001D3D
  static let gold = Color(red: 255 / 255, green: 195 / 255, blue: 0 / 255) // #FFC300
  static let signRed = Color(red: 215 / 255, green: 38 / 255, blue: 61 / 255) // #D7263D
  static let dim = Color.white.opacity(0.7)
  static let weather = Color.white.opacity(0.9)

  /// The limit's number on the white sign, per step: black, amber, orange, red (each reads on white).
  static func onSign(_ level: Int) -> Color {
    switch level {
    case 1: return Color(red: 184 / 255, green: 131 / 255, blue: 0 / 255) // #B88300
    case 2: return Color(red: 232 / 255, green: 89 / 255, blue: 12 / 255) // #E8590C
    case 3: return signRed
    default: return .black
    }
  }

  /// The limit's number on the island's black, per step: white, amber, orange, red.
  static func onDark(_ level: Int) -> Color {
    switch level {
    case 1: return gold
    case 2: return Color(red: 255 / 255, green: 154 / 255, blue: 69 / 255) // #FF9A45
    case 3: return Color(red: 255 / 255, green: 77 / 255, blue: 77 / 255) // #FF4D4D
    default: return .white
    }
  }
}

/// The words on the activity (the hint is the driving screen's own: `hudCopy.notDriving`).
enum Copy {
  static let notDriving = "Not driving?"
  static let driveTime = "Drive time"
  static let speedLimit = "Speed limit"
  static let tapURL = URL(string: "roadwise://drive")
}

extension Color {
  /// "#RRGGBB" as a colour; nil for nil or anything else.
  init?(hex: String?) {
    guard let hex = hex, hex.count == 7, hex.hasPrefix("#") else { return nil }
    let digits = hex.dropFirst()
    guard digits.allSatisfy({ $0.isHexDigit }), let n = UInt32(digits, radix: 16) else { return nil }
    self.init(
      red: Double((n >> 16) & 0xFF) / 255,
      green: Double((n >> 8) & 0xFF) / 255,
      blue: Double(n & 0xFF) / 255
    )
  }
}

enum Format {
  /// "35", or "-" when unknown.
  static func number(_ v: Double?) -> String {
    guard let v = v, v.isFinite else { return "-" }
    return String(Int(v.rounded()))
  }

  static func limitLabel(_ v: Double?, level: Int) -> String {
    guard v != nil else { return "Speed limit unknown" }
    return "Speed limit \(number(v))" + (level > 0 ? ", over the limit" : "")
  }
}

/// The drive time runs this long at most (a drive ends well before it).
enum DriveClock {
  static let span: TimeInterval = 24 * 3600

  /// The drive's start: the state's (the drive's own), else the activity's.
  static func start(_ state: LiveDriveAttributes.ContentState, _ attributes: LiveDriveAttributes) -> Date {
    Date(timeIntervalSince1970: (state.startedAt ?? attributes.startedAt) / 1000)
  }
}

/// The posted limit on the lock screen, in the driving screen's sign style for the unit: the US
/// R2-1 plate for mph (white, a black inner border, "SPEED" / "LIMIT" when 30 pt tall or more, the
/// number), the round sign for km/h (white disc, red ring, the number). The number wears the step's
/// colour (`Palette.onSign`); "-" when unknown.
struct LimitSign: View {
  let limit: Double?
  let unit: String
  let level: Int
  var height: CGFloat = 56

  /// SF's capitals and digits stand this much of the point size and sit centred in their line
  /// (0.247 of the size above them, 0.241 below), so a line placed by its centre places what shows.
  private static let cap: CGFloat = 0.705

  var body: some View {
    Group {
      if unit == "km/h" { roundSign } else { usPlate }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Format.limitLabel(limit, level: level))
  }

  /// Each line sits by its centre inside the border's inner edge: the legend's two lines 0.4 of a
  /// capital apart, and the room left split evenly over the top, the gap above the number and the
  /// bottom. Every line keeps 2.5 pt clear of the border at the sides and shrinks (to half) first.
  private var usPlate: some View {
    let w = height * 0.8
    let line = max(1.5, w * 0.025)
    let edge = 2 + line
    let legend = height * 0.167
    let numeral = height * 0.46
    let showsLegend = height >= 30
    let capL = legend * LimitSign.cap
    let capN = numeral * LimitSign.cap
    let legendSpan: CGFloat = showsLegend ? 2.4 * capL : 0
    let room = height - 2 * edge - legendSpan - capN
    let gap = room / (showsLegend ? 3 : 2)
    let speedY = edge + gap + capL / 2
    let numeralY = height - edge - gap - capN / 2
    let textWidth = w - 2 * (edge + 2.5)
    return ZStack {
      RoundedRectangle(cornerRadius: w * 0.06).fill(Color.white)
      RoundedRectangle(cornerRadius: max(0, w * 0.06 - 2))
        .strokeBorder(Color.black, lineWidth: line)
        .padding(2)
      if showsLegend {
        Text("SPEED").font(.system(size: legend, weight: .bold))
          .plateLine(width: textWidth, x: w / 2, y: speedY)
        Text("LIMIT").font(.system(size: legend, weight: .bold))
          .plateLine(width: textWidth, x: w / 2, y: speedY + 1.4 * capL)
      }
      Text(Format.number(limit))
        .font(.system(size: numeral, weight: .heavy, design: .rounded))
        .monospacedDigit()
        .foregroundColor(Palette.onSign(level))
        .plateLine(width: textWidth, x: w / 2, y: numeralY)
    }
    .foregroundColor(.black)
    .frame(width: w, height: height)
  }

  /// The number is held to 0.8 of the ring's inside, so three digits shrink before they reach it.
  private var roundSign: some View {
    let ring = max(2, height * 0.09)
    return ZStack {
      Circle().fill(Color.white)
      Circle().strokeBorder(Palette.signRed, lineWidth: ring)
      Text(Format.number(limit))
        .font(.system(size: height * 0.42, weight: .bold, design: .rounded))
        .monospacedDigit()
        .foregroundColor(Palette.onSign(level))
        .minimumScaleFactor(0.6)
        .lineLimit(1)
        .frame(width: (height - 2 * ring) * 0.8)
    }
    .frame(width: height, height: height)
  }
}

private extension View {
  /// One line of the plate: a single line that shrinks (to half) to `width` rather than run wider,
  /// centred on (x, y).
  func plateLine(width: CGFloat, x: CGFloat, y: CGFloat) -> some View {
    lineLimit(1)
      .minimumScaleFactor(0.5)
      .frame(width: width)
      .position(x: x, y: y)
  }
}

/// The limit in the Dynamic Island: the number alone, heavy, white or in the step's colour
/// (`Palette.onDark`), on one line that shrinks (to 0.6) rather than clip.
struct IslandLimit: View {
  let limit: Double?
  let level: Int
  let size: CGFloat

  var body: some View {
    Text(Format.number(limit))
      .font(.system(size: size, weight: .heavy, design: .rounded))
      .monospacedDigit()
      .foregroundColor(Palette.onDark(level))
      .lineLimit(1)
      .minimumScaleFactor(0.6)
      .accessibilityLabel(Format.limitLabel(limit, level: level))
  }
}

/// The drive time, large and white, "Drive time" under it: iOS's own timer from the drive's start
/// ("12:34", then "1:02:03" from the first hour), so it ticks every second with no update. It takes
/// the room the sign leaves, left-aligned (a timer's text fills its width), and shrinks rather than
/// reach the sign.
struct DriveTime: View {
  let start: Date
  var size: CGFloat = 38

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(timerInterval: start...start.addingTimeInterval(DriveClock.span), countsDown: false, showsHours: true)
        .font(.system(size: size, weight: .bold, design: .rounded))
        .monospacedDigit()
        .foregroundColor(.white)
        .multilineTextAlignment(.leading)
        .lineLimit(1)
        .minimumScaleFactor(0.6)
      Text(Copy.driveTime)
        .font(.system(size: 13, weight: .semibold, design: .rounded))
        .foregroundColor(Palette.dim)
        .lineLimit(1)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

/// The dangerous-weather line: its symbol and its words, when the driving screen shows an alert.
struct WeatherLine: View {
  let state: LiveDriveAttributes.ContentState

  var body: some View {
    if let kind = state.weatherKind, let text = state.weatherText {
      HStack(spacing: 6) {
        Image(systemName: WeatherSymbol.name(kind))
        Text(text).lineLimit(1)
      }
      .font(.system(size: 13, weight: .semibold, design: .rounded))
      .foregroundColor(Palette.weather)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(text)
    }
  }
}

/// "Not driving?" while the option is available.
struct NotDrivingHint: View {
  let state: LiveDriveAttributes.ContentState

  var body: some View {
    if state.notDrivingAvailable {
      Text(Copy.notDriving)
        .font(.system(size: 13, weight: .semibold, design: .rounded))
        .foregroundColor(Palette.dim)
        .lineLimit(1)
    }
  }
}

/// The lock-screen banner (and the StandBy surfaces WidgetKit derives from it).
struct LockScreenView: View {
  let state: LiveDriveAttributes.ContentState
  let start: Date

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .center, spacing: 20) {
        DriveTime(start: start)
        LimitSign(limit: state.limit, unit: state.unit, level: stepOf(state), height: 56)
      }
      WeatherLine(state: state)
      if state.notDrivingAvailable {
        HStack {
          Spacer(minLength: 0)
          NotDrivingHint(state: state)
        }
      }
    }
    .padding(.horizontal, 20)
    .padding(.vertical, 14)
    .background { ground }
  }

  /// The app's sky top to bottom when it sent all three stops; navy otherwise.
  @ViewBuilder
  var ground: some View {
    if let top = Color(hex: state.skyTop), let mid = Color(hex: state.skyMid), let low = Color(hex: state.skyLow) {
      LinearGradient(colors: [top, mid, low], startPoint: .top, endPoint: .bottom)
    } else {
      Palette.navy
    }
  }
}

/// The state's step, 0 to 3 (none: 0).
func stepOf(_ state: LiveDriveAttributes.ContentState) -> Int {
  min(3, max(0, state.limitLevel ?? 0))
}

/// Past `staleDate` (no update for 2 min: the app is gone) nothing here is live: no step colour, no
/// hint, no weather. The limit, the sky and the drive time stay.
func displayState(_ context: ActivityViewContext<LiveDriveAttributes>) -> LiveDriveAttributes.ContentState {
  guard context.isStale else { return context.state }
  var s = context.state
  s.limitLevel = 0
  s.speeding = false
  s.notDrivingAvailable = false
  s.weatherKind = nil
  s.weatherText = nil
  return s
}

struct LiveDriveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: LiveDriveAttributes.self) { context in
      let state = displayState(context)
      return LockScreenView(state: state, start: DriveClock.start(state, context.attributes))
        .activityBackgroundTint(Color(hex: state.skyMid) ?? Palette.navy)
        .activitySystemActionForegroundColor(.white)
        .widgetURL(Copy.tapURL)
    } dynamicIsland: { context in
      let state = displayState(context)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          VStack(alignment: .leading, spacing: 0) {
            IslandLimit(limit: state.limit, level: stepOf(state), size: 40)
            Text(Copy.speedLimit)
              .font(.system(size: 13, weight: .semibold, design: .rounded))
              .foregroundColor(Palette.dim)
              .lineLimit(1)
              .accessibilityHidden(true)
          }
          .padding(.leading, 6)
        }
        DynamicIslandExpandedRegion(.bottom) {
          HStack(spacing: 8) {
            WeatherLine(state: state)
            Spacer(minLength: 0)
            NotDrivingHint(state: state)
          }
          .padding(.horizontal, 6)
        }
      } compactLeading: {
        EmptyView()
      } compactTrailing: {
        IslandLimit(limit: state.limit, level: stepOf(state), size: 22)
          .padding(.trailing, 2)
      } minimal: {
        IslandLimit(limit: state.limit, level: stepOf(state), size: 17)
      }
      .keylineTint(Color(hex: state.accent) ?? Palette.gold)
      .widgetURL(Copy.tapURL)
    }
  }
}