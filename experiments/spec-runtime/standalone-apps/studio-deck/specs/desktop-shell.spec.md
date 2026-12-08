# Desktop Shell Integration (`navigator.desktopShell`)

Exposes dock progress badges, allowlisted non-reserved global hotkeys, and native notifications via `os-desktop-shell`.

## Contract
- `getShellState()` returns current shell capabilities and registered hotkeys.
- `setDockProgress(progress, badge)` clamps progress `[0..1]`.
- `registerGlobalHotkey(accelerator)` blocks reserved OS shortcuts (such as `"Cmd+Q"`) with `ReservedHotkeyError`.
- `postNativeNotification(options)` posts a rate-limited local notification.
