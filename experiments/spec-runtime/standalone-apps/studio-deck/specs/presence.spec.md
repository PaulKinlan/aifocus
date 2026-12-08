# User Presence & Focus State (`navigator.presence`)

Exposes coarse idle bucket, Focus/DND state, and screen-lock status backed by `os-presence`.

## Contract
- `readState()` returns `{ state, idleBucket, focusModeActive, screenLocked, quantized: true, platform, source, measuredAt }`.
- `watch({ intervalMs, signal })` streams Focus/DND changes as `"change"` `CustomEvent` updates and cleans up on `AbortSignal`.
- `stop()` terminates active presence watches cleanly.
