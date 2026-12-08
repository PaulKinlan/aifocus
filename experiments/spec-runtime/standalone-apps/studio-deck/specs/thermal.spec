enum ThermalState { "nominal", "fair", "serious", "critical" };

interface SystemThermal : EventTarget {
  readonly attribute ThermalState state;
  readonly attribute unsigned short level;
  readonly attribute DOMString powerSource;
  readonly attribute unsigned short? batteryPercent;
  readonly attribute boolean charging;
  readonly attribute boolean lowPowerMode;
  Promise<object> read();
  Promise<undefined> watch(optional ThermalWatchOptions options = {});
  undefined stop();
}
