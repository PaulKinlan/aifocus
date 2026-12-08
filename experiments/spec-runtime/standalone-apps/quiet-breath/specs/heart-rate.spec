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
