import Foundation
import Security

struct PushKey: Codable {
  let kid: String
  let key: Data
  let room: String
  let relay: String
  var expires: Date?
}

/// Only this item crosses the process boundary. Never place the account vault in this group.
enum PushKeys {
  enum Failure: Error { case unavailable, badSource }
  private static let lock = NSLock()
  static let group = Bundle.main.object(forInfoDictionaryKey: "ClawketPushGroup") as? String
  private static var query: [String: Any] {
    [kSecClass as String: kSecClassGenericPassword,
     kSecAttrService as String: "clawket.notifications",
     kSecAttrAccount as String: "push-v1",
     kSecAttrAccessGroup as String: group ?? ""]
  }

  private static func entries() throws -> [PushKey] {
    guard group != nil else { throw Failure.unavailable }
    var input = query
    input[kSecReturnData as String] = true
    var value: CFTypeRef?
    let result = SecItemCopyMatching(input as CFDictionary, &value)
    if result == errSecItemNotFound { return [] }
    guard result == errSecSuccess, let data = value as? Data else { throw Failure.unavailable }
    let now = Date()
    return try JSONDecoder().decode([PushKey].self, from: data).filter { ($0.expires ?? .distantFuture) > now }
  }

  static func get(_ kid: String) -> PushKey? {
    try? entries().first(where: { $0.kid == kid })
  }

  private static func save(_ entries: [PushKey]) throws {
    if entries.isEmpty {
      let status = SecItemDelete(query as CFDictionary)
      if status != errSecSuccess && status != errSecItemNotFound { throw Failure.unavailable }
      return
    }
    let data: [String: Any] = [kSecValueData as String: try JSONEncoder().encode(entries),
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
    var result = SecItemUpdate(query as CFDictionary, data as CFDictionary)
    if result == errSecItemNotFound {
      result = SecItemAdd(query.merging(data, uniquingKeysWith: { _, v in v }) as CFDictionary, nil)
    }
    if result != errSecSuccess { throw Failure.unavailable }
  }

  static func rotate(_ room: String, relay: String) throws -> [String: String] {
    guard room.range(of: #"^[a-zA-Z0-9_-]{22}$"#, options: .regularExpression) != nil,
          let url = URL(string: relay), ["https", "wss"].contains(url.scheme), url.host != nil,
          url.user == nil, url.password == nil else { throw Failure.badSource }
    lock.lock()
    defer { lock.unlock() }
    var saved = try entries()
    for index in saved.indices where saved[index].room == room && saved[index].expires == nil {
      saved[index].expires = Date().addingTimeInterval(86400)
    }
    let value = PushKey(kid: NotifySeal.random(8).base64url, key: NotifySeal.random(32), room: room, relay: relay)
    saved.append(value)
    try save(saved)
    return ["kid": value.kid, "key": value.key.base64url]
  }

  static func retain(_ rooms: [String]) throws {
    lock.lock()
    defer { lock.unlock() }
    let saved = try entries()
    let kept = saved.filter { rooms.contains($0.room) }
    if saved.count != kept.count || rooms.isEmpty { try save(kept) }
  }
}
