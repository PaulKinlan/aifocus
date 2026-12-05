import AppKit
import Foundation

let args = CommandLine.arguments
let raw = args.count > 1 ? args[1] : "generic"

let pattern: NSHapticFeedbackManager.FeedbackPattern
switch raw {
case "generic":
  pattern = .generic
case "alignment":
  pattern = .alignment
case "levelChange":
  pattern = .levelChange
default:
  let err = "{\"ok\":false,\"error\":\"invalid pattern\"}\n"
  FileHandle.standardError.write(Data(err.utf8))
  exit(2)
}

NSHapticFeedbackManager.defaultPerformer.perform(pattern, performanceTime: .now)
// Short settle tick so AppKit dispatches the actuator event before process exit.
RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02))
print("{\"ok\":true,\"pattern\":\"\(raw)\"}")
