import AppKit
import CoreGraphics
import Foundation

func finiteOr(_ value: Double, fallback: Double) -> Double {
  return value.isFinite ? value : fallback
}

func emitJson(_ payload: [String: Any]) {
  do {
    let data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
    if let text = String(data: data, encoding: .utf8) {
      print(text)
      return
    }
  } catch {
    // Fall through to minimal safe JSON below.
  }
  print("{\"available\":false,\"platform\":\"darwin\",\"reason\":\"json-serialization-failed\",\"screens\":[]}")
}

func displayRefreshHz(displayID: CGDirectDisplayID, mode: CGDisplayMode?, screen: NSScreen?) -> Double {
  if let m = mode {
    let rate = m.refreshRate
    if rate.isFinite && rate > 0 {
      return (rate * 100.0).rounded() / 100.0
    }
  }
  if let s = screen {
    if #available(macOS 12.0, *) {
      let maxFps = Double(s.maximumFramesPerSecond)
      if maxFps.isFinite && maxFps > 0 {
        return maxFps
      }
    }
  }
  return 60.0
}

func buildScreenEntry(displayID: CGDirectDisplayID, screen: NSScreen?, mainDisplayID: CGDirectDisplayID) -> [String: Any] {
  let mode = CGDisplayCopyDisplayMode(displayID)
  let physicalSize = CGDisplayScreenSize(displayID)
  let cgBounds = CGDisplayBounds(displayID)

  let scaleFactor: Double
  if let s = screen {
    scaleFactor = finiteOr(Double(s.backingScaleFactor), fallback: 1.0)
  } else if let m = mode, m.width > 0 {
    scaleFactor = finiteOr(Double(m.pixelWidth) / Double(m.width), fallback: 1.0)
  } else {
    scaleFactor = 1.0
  }

  let widthPx: Int
  let heightPx: Int
  if let m = mode, m.pixelWidth > 0, m.pixelHeight > 0 {
    widthPx = m.pixelWidth
    heightPx = m.pixelHeight
  } else if let s = screen {
    widthPx = Int((Double(s.frame.width) * scaleFactor).rounded())
    heightPx = Int((Double(s.frame.height) * scaleFactor).rounded())
  } else {
    widthPx = Int(cgBounds.width.rounded())
    heightPx = Int(cgBounds.height.rounded())
  }

  let name: String
  if let s = screen {
    if #available(macOS 10.15, *) {
      let localized = s.localizedName.trimmingCharacters(in: .whitespacesAndNewlines)
      name = localized.isEmpty ? "Display \(displayID)" : localized
    } else {
      name = "Display \(displayID)"
    }
  } else {
    name = "Display \(displayID)"
  }

  let refreshHz = displayRefreshHz(displayID: displayID, mode: mode, screen: screen)

  var maxEdr: Double = 1.0
  var potentialEdr: Double = 1.0
  if let s = screen {
    maxEdr = max(1.0, finiteOr(Double(s.maximumExtendedDynamicRangeColorComponentValue), fallback: 1.0))
    if #available(macOS 10.15, *) {
      potentialEdr = max(1.0, finiteOr(Double(s.maximumPotentialExtendedDynamicRangeColorComponentValue), fallback: maxEdr))
    } else {
      potentialEdr = maxEdr
    }
  }
  let roundedMaxEdr = (maxEdr * 1000.0).rounded() / 1000.0
  let hdrCapable = roundedMaxEdr > 1.0 || potentialEdr > 1.0

  let isPrimary = (displayID == mainDisplayID) || (CGDisplayIsMain(displayID) != 0)

  let boundsRect = screen?.frame ?? cgBounds
  let bounds: [String: Any] = [
    "x": Int(finiteOr(Double(boundsRect.origin.x), fallback: 0).rounded()),
    "y": Int(finiteOr(Double(boundsRect.origin.y), fallback: 0).rounded()),
    "width": Int(finiteOr(Double(boundsRect.size.width), fallback: 0).rounded()),
    "height": Int(finiteOr(Double(boundsRect.size.height), fallback: 0).rounded()),
  ]

  let physicalWidthMm = Int(max(0.0, finiteOr(Double(physicalSize.width), fallback: 0.0)).rounded())
  let physicalHeightMm = Int(max(0.0, finiteOr(Double(physicalSize.height), fallback: 0.0)).rounded())

  return [
    "id": Int(displayID),
    "name": name,
    "widthPx": widthPx,
    "heightPx": heightPx,
    "scaleFactor": (scaleFactor * 100.0).rounded() / 100.0,
    "refreshHz": refreshHz,
    "maxExtendedDynamicRange": roundedMaxEdr,
    "hdrCapable": hdrCapable,
    "isPrimary": isPrimary,
    "bounds": bounds,
    "physicalWidthMm": physicalWidthMm,
    "physicalHeightMm": physicalHeightMm,
  ]
}

var activeCount: UInt32 = 0
let countStatus = CGGetActiveDisplayList(0, nil, &activeCount)

if countStatus != .success || activeCount == 0 {
  let reason = countStatus != .success
    ? "cg-display-list-error-\(countStatus.rawValue)"
    : "no-active-displays"
  emitJson([
    "available": false,
    "platform": "darwin",
    "reason": reason,
    "screens": [],
  ])
  exit(0)
}

var displayIDs = [CGDirectDisplayID](repeating: 0, count: Int(activeCount))
var returnedCount: UInt32 = 0
let listStatus = CGGetActiveDisplayList(activeCount, &displayIDs, &returnedCount)
if listStatus != .success || returnedCount == 0 {
  emitJson([
    "available": false,
    "platform": "darwin",
    "reason": "cg-display-enumeration-failed",
    "screens": [],
  ])
  exit(0)
}

let mainDisplayID = CGMainDisplayID()
let nsScreens = NSScreen.screens
var screenByID: [CGDirectDisplayID: NSScreen] = [:]
for screen in nsScreens {
  if let num = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber {
    screenByID[CGDirectDisplayID(num.uint32Value)] = screen
  }
}

var screensPayload: [[String: Any]] = []
for idx in 0..<Int(returnedCount) {
  let displayID = displayIDs[idx]
  screensPayload.append(
    buildScreenEntry(displayID: displayID, screen: screenByID[displayID], mainDisplayID: mainDisplayID)
  )
}

emitJson([
  "available": !screensPayload.isEmpty,
  "platform": "darwin",
  "screens": screensPayload,
])
exit(0)
