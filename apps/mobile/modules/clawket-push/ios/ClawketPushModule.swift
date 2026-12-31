import ExpoModulesCore
import ExpoNotifications
import UserNotifications

public final class ClawketPushSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication,
      didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    if PushKeys.group != nil { NotificationCenterManager.shared.addDelegate(NoticeDelegate.current) }
    return true
  }
}

public final class ClawketPushModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClawketPush")
    Events("onOpening", "onArrived")
    Constants {
      ["available": PushKeys.group != nil, "why": PushKeys.group == nil ? "build" : nil, "environment": Self.environment()]
    }
    OnCreate { [weak self] in
      guard let self else { return }
      NoticeDelegate.current.listen(self, opened: { [weak self] in self?.sendEvent("onOpening", [:]) }, arrived: { [weak self] in self?.sendEvent("onArrived", [:]) })
    }
    OnDestroy { [weak self] in if let self { NoticeDelegate.current.leave(self) } }
    AsyncFunction("take") { NoticeDelegate.current.take() }
    AsyncFunction("prepare") { () -> Bool in true }
    AsyncFunction("rotate") { (room: String, relay: String) in
      try PushKeys.rotate(room, relay: relay)
    }
    AsyncFunction("retain") { (rooms: [String]) in
      try PushKeys.retain(rooms)
      if rooms.isEmpty { UNUserNotificationCenter.current().setBadgeCount(0) }
    }
    AsyncFunction("clear") { (keys: [[String: String]]) in
      NoticeDelegate.remove { content in
        guard let room = content.userInfo["clawketRoom"] as? String,
              let key = content.userInfo["k"] as? String else { return false }
        return keys.contains { $0["room"] == room && $0["key"] == key }
      }
    }
  }

  private static func environment() -> String {
    guard let profile = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
          let bytes = try? Data(contentsOf: profile),
          let start = bytes.range(of: Data("<?xml".utf8)), let end = bytes.range(of: Data("</plist>".utf8)),
          start.lowerBound < end.upperBound,
          let dict = try? PropertyListSerialization.propertyList(from: Data(bytes[start.lowerBound..<end.upperBound]), options: [], format: nil) as? [String: Any],
          let rights = dict["Entitlements"] as? [String: Any],
          rights["aps-environment"] as? String == "development" else { return "production" }
    return "sandbox"
  }
}
