# Jailed Workspace Files (`navigator.fileWorkspace`)

Exposes strictly sandboxed workspace CRUD, Finder tags, Quick Look previews, and reversible trash via `os-file-workspace`.

## Contract
- `listWorkspace()` lists relative files strictly inside the jailed workspace directory.
- `writeSampleFile(path, content, tags)` and `setFinderTags(path, tags)` reject path escapes (`../` or absolute paths) with `PathEscapeError`.
- `describeQuickLook(path)`, `moveToTrash(path)`, and `restoreFromTrash(trashId)` operate solely within the sandbox root.
