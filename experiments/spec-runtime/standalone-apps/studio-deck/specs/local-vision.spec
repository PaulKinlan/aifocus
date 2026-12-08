interface LocalAIVision {
  readonly attribute DOMString backend;
  readonly attribute unsigned long maxInputBytes;
  Promise<object> getCapabilities();
  Promise<object> analyzeText(any text, optional object options = {});
  Promise<object> ocrSample(optional object options = {});
  Promise<object> translatePreview(optional object options = {});
}
