# System Thermal & Power Telemetry (`navigator.thermal`)

Exposes coarse thermal pressure states (`"nominal" | "fair" | "serious" | "critical"`) and battery metadata backed by the `macos-thermal` host transport.

## Contract
- `read()` fetches a snapshot from `macos-thermal.readSnapshot` and updates `state`, `level`, `powerSource`, `batteryPercent`, `charging`, and `lowPowerMode`.
- `watch({ intervalMs, signal })` subscribes at >= 1000ms granularity, emits `"change"` `CustomEvent` updates, and unsubscribes on `AbortSignal`.
- `stop()` clears any active thermal watcher immediately.
