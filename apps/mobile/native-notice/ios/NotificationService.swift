import CryptoKit
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
  private let lock = NSLock()
  private var deliver: ((UNNotificationContent) -> Void)?
  private var fallback: UNNotificationContent?

  private func finish(_ content: UNNotificationContent?) {
    lock.lock()
    let send = deliver
    let value = content ?? fallback
    deliver = nil
    lock.unlock()
    if let value { send?(value) }
  }

  override func serviceExtensionTimeWillExpire() { finish(nil) }

  override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
    let original = request.content
    let safe = UNMutableNotificationContent()
    safe.body = NSLocalizedString("notify.other", comment: "")
    safe.sound = original.sound
    safe.badge = original.badge
    lock.lock()
    deliver = handler
    fallback = safe
    lock.unlock()
    guard let kid = original.userInfo["kid"] as? String, let source = PushKeys.get(kid),
          let raw = original.userInfo["c"] as? String, let box = Data(base64url: raw),
          let plain = NotifySeal.read(key: source.key, kid: kid, use: "down", box: box),
          let content = original.mutableCopy() as? UNMutableNotificationContent else { return finish(nil) }
    content.title = plain["t"] as? String ?? ""
    content.subtitle = plain["s"] as? String ?? ""
    content.body = plain["b"] as? String ?? safe.body
    var details: [String: Any] = ["kid": kid, "clawketRoom": source.room]
    for name in ["k", "n", "at", "ks", "test"] { details[name] = plain[name] }
    content.userInfo = details
    let choices = plain["acts"] as? [[String: String]] ?? []
    var actions = choices.prefix(3).compactMap { row -> UNNotificationAction? in
      guard let id = row["id"], let title = row["name"] else { return nil }
      return UNNotificationAction(identifier: "clawket." + id, title: title, options: .authenticationRequired)
    }
    if let title = plain["say"] as? String {
      actions.append(UNTextInputNotificationAction(identifier: "clawket.say", title: title, options: .authenticationRequired,
        textInputButtonTitle: NSLocalizedString("composer.send", comment: ""), textInputPlaceholder: ""))
    }
    guard !actions.isEmpty else { return finish(content) }
    let name = "clawket." + Data(SHA256.hash(data: Data(actions.map { $0.identifier + "=" + $0.title }
      .joined(separator: "\n").utf8)).prefix(12)).base64url
    content.categoryIdentifier = name
    let category = UNNotificationCategory(identifier: name, actions: actions, intentIdentifiers: [],
      hiddenPreviewsBodyPlaceholder: safe.body, options: [])
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { delivered in
      let used = Set(delivered.map { $0.request.content.categoryIdentifier })
      center.getNotificationCategories { categories in
        let keep = categories.filter { !$0.identifier.hasPrefix("clawket.") || used.contains($0.identifier) }
        center.setNotificationCategories(Set(keep).union([category]))
        center.getNotificationCategories { _ in self.finish(content) }
      }
    }
  }
}
