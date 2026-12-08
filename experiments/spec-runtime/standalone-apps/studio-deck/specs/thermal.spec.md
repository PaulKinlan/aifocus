# System Thermal & Battery Telemetry (`navigator.thermal`)

Reads quantized thermal pressure and battery source state from `macos-thermal`.

## Contract
- `read()` returns `{ thermalState, thermalLevel, powerSource, batteryPercent, charging, lowPowerMode, measuredAt }` and syncs attributes.
- `watch({ intervalMs, signal })` emits `"change"` `CustomEvent` updates at >= 1000ms cadence and stops on `AbortSignal`.
- `stop()` clears active subscriptions immediately.
