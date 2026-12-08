enum PressureSource { "cpu" };
enum PressureState { "nominal", "fair", "serious", "critical" };

dictionary PressureObserverOptions {
  unsigned long sampleInterval = 1000;
};

interface PressureRecord {
  readonly attribute PressureSource source;
  readonly attribute PressureState state;
  readonly attribute DOMHighResTimeStamp time;
  object toJSON();
};

callback PressureUpdateCallback = undefined (sequence<PressureRecord> changes, PressureObserver observer);

[Exposed=Window]
interface PressureObserver {
  constructor(PressureUpdateCallback callback);
  Promise<undefined> observe(PressureSource source, optional PressureObserverOptions options = {});
  undefined unobserve(PressureSource source);
  undefined disconnect();
  sequence<PressureRecord> takeRecords();
  static readonly attribute FrozenArray<PressureSource> knownSources;
};
