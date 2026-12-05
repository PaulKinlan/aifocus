import CoreBluetooth
import Foundation

func emit(_ obj: [String: Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: obj),
     let str = String(data: data, encoding: .utf8) {
    print(str)
    fflush(stdout)
  }
}

final class HeartRateBridge: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  let serviceUuid: CBUUID
  let charUuid: CBUUID
  let scanOnly: Bool
  var central: CBCentralManager!
  var activePeripheral: CBPeripheral?
  var discoveredCount = 0

  init(service: String, characteristic: String, scanOnly: Bool) {
    self.serviceUuid = CBUUID(string: service)
    self.charUuid = CBUUID(string: characteristic)
    self.scanOnly = scanOnly
    super.init()
    self.central = CBCentralManager(delegate: self, queue: .main)
  }

  func stateLabel(_ state: CBManagerState) -> String {
    switch state {
    case .poweredOn: return "poweredOn"
    case .poweredOff: return "poweredOff"
    case .unauthorized: return "unauthorized"
    case .unsupported: return "unsupported"
    case .resetting: return "resetting"
    case .unknown: return "unknown"
    @unknown default: return "unknown"
    }
  }

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    let label = stateLabel(central.state)
    emit(["event": "state", "state": label])
    guard central.state == .poweredOn else {
      if central.state == .unauthorized || central.state == .unsupported || central.state == .poweredOff {
        exit(0)
      }
      return
    }
    central.scanForPeripherals(withServices: [serviceUuid], options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
    if scanOnly {
      DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [weak self] in
        guard let self else { return }
        self.central.stopScan()
        emit(["event": "scanComplete", "count": self.discoveredCount])
        exit(0)
      }
    }
  }

  func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
    let name = peripheral.name ?? (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? "BLE Peripheral"
    discoveredCount += 1
    emit([
      "event": "device",
      "id": peripheral.identifier.uuidString,
      "name": name,
      "rssi": RSSI.intValue,
    ])
    if scanOnly || activePeripheral != nil { return }
    activePeripheral = peripheral
    peripheral.delegate = self
    central.stopScan()
    central.connect(peripheral, options: nil)
  }

  func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    emit(["event": "connected", "id": peripheral.identifier.uuidString, "name": peripheral.name ?? "BLE Peripheral"])
    peripheral.discoverServices([serviceUuid])
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    if let error {
      emit(["event": "error", "message": error.localizedDescription])
      return
    }
    for service in peripheral.services ?? [] {
      peripheral.discoverCharacteristics([charUuid], for: service)
    }
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    if let error {
      emit(["event": "error", "message": error.localizedDescription])
      return
    }
    for char in service.characteristics ?? [] where char.uuid == charUuid {
      peripheral.setNotifyValue(true, for: char)
      emit(["event": "subscribed", "serviceUuid": service.uuid.uuidString, "charUuid": char.uuid.uuidString])
    }
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
    if let error {
      emit(["event": "error", "message": error.localizedDescription])
      return
    }
    guard let data = characteristic.value else { return }
    let bytes = [UInt8](data).map { Int($0) }
    emit([
      "event": "reading",
      "deviceName": peripheral.name ?? "BLE Peripheral",
      "serviceUuid": serviceUuid.uuidString,
      "charUuid": characteristic.uuid.uuidString,
      "bytes": bytes,
      "ts": Int(Date().timeIntervalSince1970 * 1000),
    ])
  }
}

let args = CommandLine.arguments
var service = "180D"
var char = "2A37"
var scanOnly = false
var i = 1
while i < args.count {
  switch args[i] {
  case "--service" where i + 1 < args.count:
    service = args[i + 1]; i += 2
  case "--char" where i + 1 < args.count:
    char = args[i + 1]; i += 2
  case "--scan-only":
    scanOnly = true; i += 1
  default:
    i += 1
  }
}

let bridge = HeartRateBridge(service: service, characteristic: char, scanOnly: scanOnly)
_ = bridge
RunLoop.main.run()
