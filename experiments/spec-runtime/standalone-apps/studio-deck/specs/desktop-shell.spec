interface DesktopShell : EventTarget {
  readonly attribute double? dockProgress;
  readonly attribute DOMString? badgeLabel;
  readonly attribute sequence<DOMString> registeredHotkeys;
  Promise<object> getShellState();
  Promise<object> setDockProgress(double progress, optional DOMString badge);
  Promise<object> registerGlobalHotkey(DOMString accelerator, optional DOMString id);
  Promise<object> unregisterGlobalHotkey(optional object options = {});
  Promise<object> postNativeNotification(optional object options = {});
  Promise<undefined> watchHotkeys(optional object options = {});
  undefined stop();
}
