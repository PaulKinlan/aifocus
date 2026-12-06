import Foundation
import Metal

let physicalMemoryBytes: UInt64 = ProcessInfo.processInfo.physicalMemory

let hasMetal: Bool
let unifiedMemory: Bool
let recommendedWorkingSetBytes: UInt64
let gpuFamily: String

if let device = MTLCreateSystemDefaultDevice() {
  hasMetal = true
  unifiedMemory = device.hasUnifiedMemory
  recommendedWorkingSetBytes = device.recommendedMaxWorkingSetSize

  if #available(macOS 13.0, *), device.supportsFamily(.metal3) {
    gpuFamily = "metal3"
  } else if device.supportsFamily(.apple8) {
    gpuFamily = "apple8"
  } else if device.supportsFamily(.apple7) {
    gpuFamily = "apple7"
  } else if device.supportsFamily(.mac2) {
    gpuFamily = "mac2"
  } else {
    gpuFamily = "metal"
  }
} else {
  hasMetal = false
  unifiedMemory = false
  recommendedWorkingSetBytes = 0
  gpuFamily = "none"
}

let json = "{\"hasMetal\":\(hasMetal),\"unifiedMemory\":\(unifiedMemory),\"recommendedWorkingSetBytes\":\(recommendedWorkingSetBytes),\"physicalMemoryBytes\":\(physicalMemoryBytes),\"gpuFamily\":\"\(gpuFamily)\"}"
print(json)
