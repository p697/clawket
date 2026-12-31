import ExpoNotifications
import UIKit
import UserNotifications

final class NoticeDelegate: NotificationDelegate {
  static let current = NoticeDelegate()
  private var taps: [[String: String]] = []
  private var owner: ObjectIdentifier?
  private var callback: (() -> Void)?
  private var tested: (() -> Void)?
  private let lock = NSLock()

  func listen(_ module: AnyObject, opened: @escaping () -> Void, arrived: @escaping () -> Void) {
    lock.lock()
    owner = ObjectIdentifier(module)
    callback = opened
    tested = arrived
    lock.unlock()
  }

  /// A reload can make the next module before the old one is destroyed. Only the one that listens stops listening.
  func leave(_ module: AnyObject) {
    lock.lock()
    defer { lock.unlock() }
    guard owner == ObjectIdentifier(module) else { return }
    owner = nil
    callback = nil
    tested = nil
  }

  func take() -> [[String: String]] {
    lock.lock()
    defer { lock.unlock() }
    let list = taps
    taps.removeAll()
    return list
  }

  static func remove(where matches: @escaping (UNNotificationContent) -> Bool) {
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { items in
      center.removeDeliveredNotifications(withIdentifiers: items.compactMap {
        matches($0.request.content) ? $0.request.identifier : nil
      })
    }
  }

  /// In front the page shows everything itself. Only a test that the user asked for is drawn over it.
  func willPresent(_ notification: UNNotification, completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) -> Bool {
    guard notification.request.content.userInfo["test"] as? Bool == true else { return false }
    completionHandler([.banner, .list, .sound])
    lock.lock()
    let listener = tested
    lock.unlock()
    listener?()
    return true
  }

  func didReceive(_ response: UNNotificationResponse, completionHandler: @escaping () -> Void) -> Bool {
    let content = response.notification.request.content
    let info = content.userInfo
    guard let kid = info["kid"] as? String, let source = PushKeys.get(kid) else { return false }
    let choice = response.actionIdentifier
    if choice == UNNotificationDismissActionIdentifier { completionHandler(); return true }
    let key = info["k"] as? String
    if choice == UNNotificationDefaultActionIdentifier {
      var row = ["room": source.room]
      row["key"] = key
      row["draft"] = info["draft"] as? String
      lock.lock()
      taps.append(row)
      let listener = callback
      lock.unlock()
      listener?()
      completionHandler()
      return true
    }
    guard let key, let nonce = info["n"] as? String, choice.hasPrefix("clawket.") else { return false }
    let text = (response as? UNTextInputNotificationResponse)?.userText
    // expo-notifications completes the response itself as soon as this returns. A second time from here, off the main
    // thread, ends the app. What keeps an app in the background awake until the answer is away is the task. Both tries of
    // `reply` together end well before the system's limit of 30 seconds.
    let app = UIApplication.shared
    let hold = app.beginBackgroundTask(withName: "clawket.reply")
    Task {
      defer { app.endBackgroundTask(hold) }
      if let reason = await Self.reply(source, key: key, nonce: nonce, action: String(choice.dropFirst(8)), text: text) {
        let failure = UNMutableNotificationContent()
        failure.title = content.title
        failure.body = reason
        var details = ["kid": kid, "clawketRoom": source.room, "k": key]
        details["draft"] = text
        failure.userInfo = details
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(
          identifier: "clawket.failure." + UUID().uuidString, content: failure, trigger: nil))
      }
    }
    return true
  }

  func didReceive(_ userInfo: [AnyHashable: Any], completionHandler: @escaping (UIBackgroundFetchResult) -> Void) -> Bool {
    guard let kid = userInfo["kid"] as? String, let source = PushKeys.get(kid),
          let raw = userInfo["c"] as? String, let box = Data(base64url: raw),
          let plain = NotifySeal.read(key: source.key, kid: kid, use: "down", box: box),
          let keys = plain["keep"] as? [String], let at = plain["at"] as? Double else { return false }
    Self.remove { item in
      guard item.userInfo["clawketRoom"] as? String == source.room,
            let listed = item.userInfo["ks"] as? [String], !listed.isEmpty,
            let time = item.userInfo["at"] as? Double else { return false }
      return time <= at && !listed.contains(where: keys.contains)
    }
    completionHandler(.newData)
    return true
  }

  private static func reply(_ source: PushKey, key: String, nonce: String, action: String, text: String?) async -> String? {
    let failed = NSLocalizedString("notify.notSent", comment: "")
    let unsure = NSLocalizedString("conv.unsureWhy", comment: "")
    let id = NotifySeal.random(18).base64url
    var value: [String: Any] = ["v": 1, "id": id, "at": Int(Date().timeIntervalSince1970 * 1000),
      "do": action, "k": key, "n": nonce]
    value["text"] = text
    guard let body = NotifySeal.action(key: source.key, kid: source.kid, value: value),
          var base = URLComponents(string: source.relay) else { return failed }
    base.scheme = "https"
    base.path = "/v1/act/" + source.room
    base.query = nil
    base.fragment = nil
    guard let url = base.url else { return failed }
    var request = URLRequest(url: url, timeoutInterval: 7)
    request.httpMethod = "POST"
    request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
    let session = URLSession(configuration: .ephemeral)
    defer { session.finishTasksAndInvalidate() }
    for _ in 0..<2 {
      do {
        let (bytes, response) = try await session.upload(for: request, from: body)
        let status = (response as? HTTPURLResponse)?.statusCode
        if status == 503 || status == 429 { return failed }
        guard status == 200, let result = NotifySeal.read(key: source.key, kid: source.kid, use: "back", box: bytes),
              result["id"] as? String == id else { return unsure }
        if result["ok"] as? Bool == true { return nil }
        switch result["how"] as? String {
        case "gone": return NSLocalizedString("notify.alreadyHandled", comment: "")
        case "no": return result["why"] as? String ?? failed
        default: return unsure
        }
      } catch { continue }
    }
    return unsure
  }
}
