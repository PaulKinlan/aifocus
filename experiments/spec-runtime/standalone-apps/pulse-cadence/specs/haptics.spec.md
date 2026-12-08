# macOS Force Touch Haptic Feedback (`navigator.haptics`)

Exposes rate-limited tactile actuation backed by the `macos-haptics` host transport.

## Contract
- `patterns` returns `["generic", "alignment", "levelChange"]`.
- `pulse(pattern)` validates pattern against the allowlist (throwing `TypeError` otherwise) and forwards `userActivation` to `macos-haptics.perform` under a 50ms host cooldown.
- `playPattern(patterns, intervalMs, { signal })` sequences multiple cues with cancellation support via `AbortSignal`.
- `stop()` cancels any in-progress cue sequence immediately.
