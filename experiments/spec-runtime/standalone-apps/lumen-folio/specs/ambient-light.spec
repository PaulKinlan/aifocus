interface QuantizedAmbientLight : EventTarget {
  readonly attribute unsigned long illuminance;
  readonly attribute DOMString level;
  readonly attribute double brightnessStep;
  readonly attribute boolean quantized;
  Promise<AmbientLightReading> read();
  Promise<undefined> start(optional AmbientLightStartOptions options = {});
  undefined stop();
}

Hardware Spec & Privacy Boundary:
Reads display brightness and ambient light telemetry through the host's
quantized reader (`macos-ambient-light`). Raw sensor values never leave the
host boundary; readings arrive already quantized into 5 coarse buckets:
dark (5 lux), dim (30 lux), indoor (180 lux), bright (650 lux), and
sunlight (2500 lux), with brightness rounded to 0.1 increments.

Assertions:
- navigator.ambientLight is mounted before author modules evaluate
- read() returns { illuminance, level, brightnessStep, quantized: true }
- start({ intervalMs, signal }) updates illuminance/level and aborts cleanly
