import ExpoModulesCore
import Foundation

public final class ClawketClientModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClawketClient")

    Function("page") { () -> [String: String]? in
      guard let file = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "client")
      else { return nil }
      return ["uri": file.absoluteString, "root": file.deletingLastPathComponent().absoluteString]
    }

    AsyncFunction("prepareStorage") {
      let manager = FileManager.default
      var folder = try manager.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        .appendingPathComponent("client", isDirectory: true)
      try manager.createDirectory(at: folder, withIntermediateDirectories: true)
      var attributes = URLResourceValues()
      attributes.isExcludedFromBackup = true
      try folder.setResourceValues(attributes)
    }
  }
}
