# BLE Heart-Rate Recovery Stream (`navigator.heartRate`)

Exposes Bluetooth LE Heart Rate Service `0x180D` / Characteristic `0x2A37` measurements via `ble-gatt`.

## Contract
- `start({ mode, signal })` subscribes to `0x2A37` packets, decodes 8-bit/16-bit BPM and RR-intervals via `parseMeasurement(bytes)`, and emits `"reading"` `CustomEvent` updates.
- `stop()` and `AbortSignal` unsubscribe immediately.
