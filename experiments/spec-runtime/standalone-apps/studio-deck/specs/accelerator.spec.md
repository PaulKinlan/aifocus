# Compute & Accelerator Budget (`navigator.accelerator`)

Queries coarse CPU/GPU/NPU headroom and unified memory tier backed by `os-accelerator`.

## Contract
- `readBudget()` resolves `{ tier, recommendedModelGb, backend, unifiedMemory, quantized: true, platform, source, measuredAt }`.
- Updates `tier`, `recommendedModelGb`, `backend`, `unifiedMemory`, and `platform` getters without exposing exact raw hardware serial numbers.
