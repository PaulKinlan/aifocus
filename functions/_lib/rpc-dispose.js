// Releases an RPC stub obtained from a binding (env.ARTIFACTS.get(),
// Durable Object stubs, ...). Stubs implement Symbol.dispose() — the
// documented disposer that `using` declarations compile to (Workers RPC
// lifecycle docs) — while plain objects in tests may only implement a named
// dispose(). Preferring Symbol.dispose and falling back to dispose() covers
// both the real runtime and simple mocks. Dropping a stub without releasing
// it makes the runtime log "An RPC stub was not disposed properly" (gh#189).
// Disposal is best-effort: failures never mask the surrounding result.
export function disposeRpcStub(stub) {
  if (!stub) return;
  try {
    if (typeof stub[Symbol.dispose] === "function") {
      stub[Symbol.dispose]();
      return;
    }
    if (typeof stub.dispose === "function") stub.dispose();
  } catch {
    // The stub is being dropped either way; a disposal error must not
    // overwrite the caller's own result or error.
  }
}
