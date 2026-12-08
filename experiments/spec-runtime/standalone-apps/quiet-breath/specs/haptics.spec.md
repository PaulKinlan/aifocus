# macOS Force Touch Tactile Pacing (`navigator.haptics`)

Exposes subtle trackpad haptic cues backed by the `macos-haptics` host transport.

## Contract
- `pulse(pattern)` accepts `"generic"`, `"alignment"`, or `"levelChange"` (throwing `TypeError` for invalid patterns) and requires transient `userActivation` with a 50ms host cooldown.
- `playPattern(patterns, intervalMs, { signal })` sequences phased cues and supports `AbortSignal` cancellation.
- `stop()` halts active cue playback.
