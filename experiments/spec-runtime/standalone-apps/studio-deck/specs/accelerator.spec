interface AcceleratorBudget {
  readonly attribute DOMString tier;
  readonly attribute unsigned short recommendedModelGb;
  readonly attribute DOMString backend;
  readonly attribute boolean unifiedMemory;
  readonly attribute boolean quantized;
  readonly attribute DOMString platform;
  Promise<object> readBudget();
}
