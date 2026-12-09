// DriveDetect — the iOS drive detector's bridge (plan §3.1.1; `src/detect/types.ts` is the binding
// contract). A second Expo module in the drive-sense pod, registered for Apple only: Android has no
// such module, and JS reads its absence as "drives start only from the Start card". Every method runs
// on main, where the detector lives; only `discardDrive` on the live drive rejects (E_BUSY).
import ExpoModulesCore
import Foundation

public final class DriveDetectModule: Module, DriveSenseEventSink {
  public func definition() -> ModuleDefinition {
    Name("DriveDetect")

    // Keep this list identical to DRIVE_DETECT_EVENTS in src/detect/types.ts.
    Events("detectState", "driveStarted", "driveEnded", "carLink")

    OnCreate {
      EventHub.detect.attach(self)
    }

    OnDestroy {
      EventHub.detect.detach(self)
    }

    // Buffering (README §3): an event nobody listens for waits for the first listener.
    OnStartObserving("detectState") { EventHub.detect.startObserving("detectState") }
    OnStopObserving("detectState") { EventHub.detect.stopObserving("detectState") }
    OnStartObserving("driveStarted") { EventHub.detect.startObserving("driveStarted") }
    OnStopObserving("driveStarted") { EventHub.detect.stopObserving("driveStarted") }
    OnStartObserving("driveEnded") { EventHub.detect.startObserving("driveEnded") }
    OnStopObserving("driveEnded") { EventHub.detect.stopObserving("driveEnded") }
    OnStartObserving("carLink") { EventHub.detect.startObserving("carLink") }
    OnStopObserving("carLink") { EventHub.detect.stopObserving("carLink") }

    AsyncFunction("setArmed") { (armed: Bool, ownerId: String, promise: Promise) in
      promise.resolve(DriveDetector.shared.setArmed(armed, ownerId: ownerId))
    }.runOnQueue(.main)

    AsyncFunction("getState") { (promise: Promise) in
      promise.resolve(DriveDetector.shared.getState())
    }.runOnQueue(.main)

    // The one "Always" request: only from While Using, once (an ask iOS never showed is not spent).
    AsyncFunction("requestAlways") { (promise: Promise) in
      DriveDetectAccess.shared.requestAlways { promise.resolve($0) }
    }.runOnQueue(.main)

    AsyncFunction("startWaiting") { (promise: Promise) in
      promise.resolve(DriveDetector.shared.startWaiting())
    }.runOnQueue(.main)

    AsyncFunction("extendWaiting") { (promise: Promise) in
      let until = DriveDetector.shared.extendWaiting()
      promise.resolve(until.map { NSNumber(value: Int64(jsRound($0))) })
    }.runOnQueue(.main)

    AsyncFunction("cancelWaiting") { (promise: Promise) in
      DriveDetector.shared.cancelWaiting()
      promise.resolve(nil)
    }.runOnQueue(.main)

    AsyncFunction("notDriving") { (promise: Promise) in
      DriveDetector.shared.notDriving()
      promise.resolve(nil)
    }.runOnQueue(.main)

    // A file with no end that is not the live drive is listed as an orphan (ended) for JS to adopt.
    AsyncFunction("listDrives") { (promise: Promise) in
      let d = DriveDetector.shared
      let liveId = d.isRecording ? d.rec?.driveId : nil
      RowJournal.shared.list(liveId: liveId, recordKnown: d.rec != nil) { promise.resolve($0) }
    }.runOnQueue(.main)

    AsyncFunction("readRows") { (driveId: String, afterSeq: Int, limit: Int, promise: Promise) in
      guard DriveDetectModule.isDriveId(driveId) else {
        let none: [String: Any] = ["rows": [Any](), "lastSeq": max(0, afterSeq), "done": true]
        promise.resolve(none)
        return
      }
      let n = min(max(1, limit), DetectPolicy.READ_ROWS_MAX)
      RowJournal.shared.read(driveId, afterSeq: max(0, afterSeq), limit: n) { rows, last, done in
        let page: [String: Any] = ["rows": rows, "lastSeq": last, "done": done]
        promise.resolve(page)
      }
    }.runOnQueue(.main)

    AsyncFunction("discardDrive") { (driveId: String, promise: Promise) in
      if DriveDetector.shared.isLive(driveId) {
        promise.reject("E_BUSY", "the drive is still recording")
        return
      }
      guard DriveDetectModule.isDriveId(driveId) else {
        promise.resolve(nil)
        return
      }
      RowJournal.shared.delete(driveId) { promise.resolve(nil) }
    }.runOnQueue(.main)

    // The sign-out, device and account-switch wipes: sensing stops, every journal file goes, the
    // record is emptied (no owner, last end, parked region, rest or drive) and the detector is off.
    AsyncFunction("wipe") { (promise: Promise) in
      DriveDetector.shared.wipe { promise.resolve(nil) }
    }.runOnQueue(.main)

    // RoadWise came to the front: an "app" wake (the detector also takes one on didBecomeActive).
    AsyncFunction("appForeground") { (promise: Promise) in
      DriveDetector.shared.appForeground()
      promise.resolve(nil)
    }.runOnQueue(.main)

    // Settings › Notifications › "Drive started": whether an automatic drive's start posts the note.
    AsyncFunction("setStartNote") { (on: Bool, promise: Promise) in
      DriveNotifier.setEnabled(on)
      promise.resolve(nil)
    }.runOnQueue(.main)

    // Settings › Your car › "Only with my car": automatic drives start only with the car connected.
    AsyncFunction("setCarOnly") { (on: Bool, promise: Promise) in
      CarLink.setCarOnly(on)
      promise.resolve(nil)
    }.runOnQueue(.main)

    // The car link (round 11): the audio route's Bluetooth and CarPlay outputs, read only; the
    // paired cars live natively, so the detector reads them with no JS. Each answers the state.
    AsyncFunction("carLinkState") { (promise: Promise) in
      promise.resolve(CarLink.shared.state())
    }.runOnQueue(.main)

    AsyncFunction("pairCar") { (uid: String, promise: Promise) in
      promise.resolve(CarLink.shared.pair(uid))
    }.runOnQueue(.main)

    AsyncFunction("forgetCar") { (uid: String, promise: Promise) in
      promise.resolve(CarLink.shared.forget(uid))
    }.runOnQueue(.main)

    AsyncFunction("notMyCar") { (uid: String, promise: Promise) in
      promise.resolve(CarLink.shared.notMine(uid))
    }.runOnQueue(.main)

    // An account's own pairings handed back as it signs in again on this phone (its copy, as JSON).
    AsyncFunction("restoreCarLink") { (record: String, promise: Promise) in
      promise.resolve(CarLink.shared.restore(record))
    }.runOnQueue(.main)
  }

  /// A drive id names a file: a lowercase UUID and nothing else.
  static func isDriveId(_ s: String) -> Bool {
    s.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", options: .regularExpression) != nil
  }

  // MARK: - DriveSenseEventSink

  func deliver(_ event: String, _ body: [String: Any]) {
    sendEvent(event, body.mapValues { $0 as Any? })
  }
}
