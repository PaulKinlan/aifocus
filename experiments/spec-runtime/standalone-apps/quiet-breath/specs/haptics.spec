enum HapticPattern { "generic", "alignment", "levelChange" };

interface MacOSHaptics {
  readonly attribute sequence<DOMString> patterns;
  readonly attribute unsigned long long? lastTriggerAt;
  Promise<object> pulse(optional HapticPattern pattern = "generic");
  Promise<sequence<object>> playPattern(sequence<HapticPattern> patterns, optional unsigned long intervalMs = 80, optional AbortOptions options = {});
  undefined stop();
}
