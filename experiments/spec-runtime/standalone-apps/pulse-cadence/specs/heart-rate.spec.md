# Bluetooth SIG Heart Rate Monitor (0x180D / 0x2A37)

Exposes an `EventTarget` at `navigator.heartRate` backed by the `ble-gatt` host transport.

## Contract
- `bpm`, `sensorContact`, `rrIntervals`, and `deviceName` reflect the most recent decoded 0x2A37 notification packet.
- `parseMeasurement(rawBytes)` decodes 8-bit or 16-bit little-endian BPM, contact status bits, and 1/1024s RR-interval values in milliseconds.
- `listDevices({ mode })` enumerates nearby heart-rate sensors for simulator or CoreBluetooth native mode.
- `start({ mode, signal })` subscribes via `ble-gatt` and dispatches `"reading"` `CustomEvent` notifications while honoring `AbortSignal`.
- `stop()` cancels active GATT subscriptions cleanly.
