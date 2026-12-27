import Foundation

@main enum Vectors {
  static func main() throws {
    let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
    let vectors = try JSONDecoder().decode([[String: String]].self, from: data)
    precondition(!vectors.isEmpty)
    for row in vectors {
      var key = Data()
      var hex = row["key"]![...]
      while !hex.isEmpty {
        key.append(UInt8(hex.prefix(2), radix: 16)!)
        hex = hex.dropFirst(2)
      }
      let payload = Data(base64url: row["sealed"]!)!
      let expected = try JSONSerialization.jsonObject(with: Data(row["json"]!.utf8)) as! NSDictionary
      let opened = NotifySeal.read(key: key, kid: row["kid"]!, use: row["use"]!, box: payload)
      precondition(expected.isEqual(opened))
      let outbound = NotifySeal.action(key: key, kid: row["kid"]!, value: opened!)!
      precondition(outbound.prefix(8) == Data(base64url: row["kid"]!)!)
      let result = NotifySeal.read(key: key, kid: row["kid"]!, use: "up", box: Data(outbound.dropFirst(8)))
      precondition(expected.isEqual(result))
    }
    print("Verified \(vectors.count) notice fixtures and native action round trips.")
  }
}
