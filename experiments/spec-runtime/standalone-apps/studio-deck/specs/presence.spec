interface UserPresence : EventTarget {
  readonly attribute DOMString state;
  readonly attribute DOMString idleBucket;
  readonly attribute boolean focusModeActive;
  readonly attribute boolean screenLocked;
  readonly attribute boolean quantized;
  Promise<object> readState();
  Promise<undefined> watch(optional PresenceWatchOptions options = {});
  undefined stop();
}
