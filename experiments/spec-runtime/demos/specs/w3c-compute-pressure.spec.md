# Compute Pressure Level 1 (W3C Working Draft Excerpt)

Primary source: https://w3c.github.io/compute-pressure/

This specification defines an API for observing coarse compute thermal/load pressure states so pages can scale back expensive effects before thermal throttling or battery exhaustion occurs.

## WebIDL Definition

```webidl
enum PressureSource {
  "cpu"
};

enum PressureState {
  "nominal",
  "fair",
  "serious",
  "critical"
};

dictionary PressureObserverOptions {
  [EnforceRange] unsigned long sampleInterval = 1000;
};

[Exposed=(DedicatedWorker,SharedWorker,Window), SecureContext]
interface PressureRecord {
  readonly attribute PressureSource source;
  readonly attribute PressureState state;
  readonly attribute DOMHighResTimeStamp time;
  [Default] object toJSON();
};

callback PressureUpdateCallback = undefined (
  sequence<PressureRecord> changes,
  PressureObserver observer
);

[Exposed=(DedicatedWorker,SharedWorker,Window), SecureContext]
interface PressureObserver {
  constructor(PressureUpdateCallback callback);

  Promise<undefined> observe(PressureSource source,
                             optional PressureObserverOptions options = {});
  undefined unobserve(PressureSource source);
  undefined disconnect();
  sequence<PressureRecord> takeRecords();

  [SameObject] static readonly attribute FrozenArray<PressureSource> knownSources;
};
```

## Processing Model & Host Mapping

1. `PressureObserver.knownSources` returns frozen `["cpu"]`.
2. `new PressureObserver(callback)` throws `TypeError` when `callback` is not callable.
3. Calling `observe(source, options)` rejects with `DOMException(..., "NotSupportedError")` for any source outside `knownSources`, and subscribes to host telemetry via `macos-thermal` (`watch`, minimum `1000` ms `intervalMs`).
4. Each incoming snapshot produces `[new PressureRecord("cpu", snap.thermalState, performance.now())]` where `state` is clamped to `"nominal" | "fair" | "serious" | "critical"`, delivered to `callback(changes, observer)`.
5. `disconnect()` clears queued records and cancels the underlying host subscription immediately.

## Privacy & Rate Coarsening

Raw core temperatures, voltages, and per-process frequencies are NOT exposed. Only coarse discrete states (`nominal`, `fair`, `serious`, `critical`) leave the host boundary at intervals >= 1000ms.

## Contract Assertions

- `window.PressureObserver.knownSources` includes `"cpu"`
- `new window.PressureObserver()` without a function throws `TypeError`
- `await obs.observe("cpu", { sampleInterval: 1000 })` invokes callback with a `PressureRecord` (`source === "cpu"`)
- `obs.disconnect()` stops host subscription cleanly
