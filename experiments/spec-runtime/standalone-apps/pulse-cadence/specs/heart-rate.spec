interface HeartRateMonitor : EventTarget {
  readonly attribute unsigned short? bpm;
  readonly attribute boolean? sensorContact;
  readonly attribute sequence<double> rrIntervals;
  readonly attribute DOMString? deviceName;
  object parseMeasurement(BufferSource rawBytes);
  Promise<object> listDevices(optional HeartRateModeOptions options = {});
  Promise<undefined> start(optional HeartRateStartOptions options = {});
  undefined stop();
}

Hardware Protocol (Bluetooth SIG Heart Rate Service 0x180D / Characteristic 0x2A37):
- Byte 0: flags bitmask (bit 0: uint8 vs uint16 BPM, bits 1-2: sensor contact, bit 4: RR intervals)
- start({ mode, signal }) subscribes via ble-gatt transport and emits "reading" CustomEvents.
