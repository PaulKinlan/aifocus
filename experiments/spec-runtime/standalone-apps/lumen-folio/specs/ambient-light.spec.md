# Quantized Ambient Light Sensor (`navigator.ambientLight`)

Exposes privacy-preserving 5-bucket luminance readings via the `macos-ambient-light` host transport.

## Contract
- Raw sensor luminance never crosses the host boundary; readings are quantized to 5 discrete tiers: `dark` (5 lux), `dim` (30 lux), `indoor` (180 lux), `bright` (650 lux), and `sunlight` (2500 lux), with `brightnessStep` rounded to `0.1`.
- `read()` resolves `{ illuminance, level, brightnessStep, quantized: true }` and updates attributes.
- `start({ intervalMs, signal })` subscribes at >= 1000ms intervals and emits `"reading"` `CustomEvent` notifications.
- `stop()` cancels active ambient-light watchers cleanly.
