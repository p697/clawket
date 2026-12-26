import CryptoKit
import Foundation

enum NotifySeal {
  static func random(_ length: Int) -> Data {
    var random = SystemRandomNumberGenerator()
    return Data((0..<length).map { _ in UInt8.random(in: 0...255, using: &random) })
  }

  private static func purpose(_ use: String, _ kid: String) -> Data {
    Data("clawket-push/1|\(use)|\(kid)".utf8)
  }

  static func action(key: Data, kid: String, value: [String: Any]) -> Data? {
    guard key.count == 32, let id = Data(base64url: kid), id.count == 8,
          var input = try? JSONSerialization.data(withJSONObject: value) else { return nil }
    input.append(Data(repeating: 32, count: (256 - input.count % 256) % 256))
    guard input.count + 36 <= 16384,
          let result = try? ChaChaPoly.seal(input, using: SymmetricKey(data: key),
            authenticating: purpose("up", kid)) else { return nil }
    return id + result.combined
  }

  static func read(key: Data, kid: String, use: String, box: Data) -> [String: Any]? {
    guard key.count == 32, Data(base64url: kid)?.count == 8, box.count <= 16384,
          let sealed = try? ChaChaPoly.SealedBox(combined: box),
          let body = try? ChaChaPoly.open(sealed, using: SymmetricKey(data: key),
            authenticating: purpose(use, kid)) else { return nil }
    return try? JSONSerialization.jsonObject(with: body) as? [String: Any]
  }
}

extension Data {
  init?(base64url value: String) {
    let input = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    self.init(base64Encoded: input + String(repeating: "=", count: (4 - input.count % 4) % 4))
  }

  var base64url: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}
