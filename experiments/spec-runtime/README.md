# Spec Runtime (Moved to Standalone Repository)

The Spec Runtime workbench, host transports, macOS Swift helpers, 5 × 5 standalone app testbed, and test suite have graduated into a dedicated public repository:

- **GitHub repository:** https://github.com/PaulKinlan/spec-runtime
- **Live 5 × 5 standalone testbed (Cloudflare Workers):** https://spec-runtime-standalone.kinlan-test.workers.dev/
- **Lab entry on `aifoc.us`:** https://aifoc.us/labs/platform-observability/spec-runtime/
- **Architecture & design docs:** [../../docs/dev-trials/README.md](../../docs/dev-trials/README.md) (mirrored under `docs/` in `PaulKinlan/spec-runtime`)

## Quickstart

```bash
git clone https://github.com/PaulKinlan/spec-runtime.git
cd spec-runtime
npm install
npm run build-helpers

# Launch Chrome for Testing + live Workbench side-by-side against the Cloudflare Workers 5x5 testbed
npm run demo

# Deterministic offline fallback
npm run demo:mock
```
