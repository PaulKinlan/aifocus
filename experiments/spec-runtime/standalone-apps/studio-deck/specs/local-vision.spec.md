# Local Offline Text & Vision Triage (`navigator.localVision`)

Performs offline language/sentiment analysis, fixture OCR, and translation previews under an 8192-byte input cap via `os-local-ai-vision`.

## Contract
- `getCapabilities()` reports `{ backend, maxInputBytes: 8192, offline }`.
- `analyzeText(text, options)` rejects payloads over 8192 UTF-8 bytes with `RangeError` (`InputTooLarge`).
- `ocrSample(options)` and `translatePreview(options)` execute locally with zero network egress.
