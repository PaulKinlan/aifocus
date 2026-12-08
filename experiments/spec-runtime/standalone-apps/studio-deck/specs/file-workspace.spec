interface FileWorkspace : EventTarget {
  readonly attribute sequence<object> files;
  Promise<object> listWorkspace();
  Promise<object> writeSampleFile(DOMString path, optional DOMString content = "", optional sequence<DOMString> tags = []);
  Promise<object> setFinderTags(DOMString path, optional sequence<DOMString> tags = []);
  Promise<object> describeQuickLook(DOMString path);
  Promise<object> moveToTrash(DOMString path);
  Promise<object> restoreFromTrash(any trashIdOrOptions);
  undefined stop();
}
