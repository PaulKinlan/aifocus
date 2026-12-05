import Foundation

let info = ProcessInfo.processInfo
let level: Int
let stateName: String

switch info.thermalState {
case .nominal:
  level = 0
  stateName = "nominal"
case .fair:
  level = 1
  stateName = "fair"
case .serious:
  level = 2
  stateName = "serious"
case .critical:
  level = 3
  stateName = "critical"
@unknown default:
  level = 0
  stateName = "nominal"
}

let json = "{\"thermalState\":\"\(stateName)\",\"thermalLevel\":\(level),\"lowPowerMode\":\(info.isLowPowerModeEnabled)}"
print(json)
