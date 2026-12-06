import assert from "node:assert/strict";
import test from "node:test";

import { TransportRouter } from "../src/transports/index.js";
import {
  ALLOWED_MDNS_SERVICES,
  assertAllowedMdnsService,
  createOsMdnsTransport,
  osMdnsTransport,
  parseDnsSdBrowseOutput,
} from "../src/transports/os-mdns.js";
import {
  ALLOWED_BUILTIN_ACTIONS,
  APP_INTENTS_COOLDOWN_MS,
  assertAllowedActionId,
  createOsAppIntentsTransport,
  osAppIntentsTransport,
} from "../src/transports/os-app-intents.js";

const RAW_IPV4_CHECK_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const RAW_IPV6_CHECK_RE = /(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{0,4}|fe80::|::ffff:|::1/i;

function assertNoRawIps(payload) {
  const serialized = JSON.stringify(payload);
  assert.equal(RAW_IPV4_CHECK_RE.test(serialized), false, `Found raw IPv4 in payload: ${serialized}`);
  assert.equal(RAW_IPV6_CHECK_RE.test(serialized), false, `Found raw IPv6 in payload: ${serialized}`);
}

// ---------------------------------------------------------------------------
// os-mdns tests
// ---------------------------------------------------------------------------

test("os-mdns exports metadata and enforces ALLOWED_MDNS_SERVICES allowlist", () => {
  assert.equal(osMdnsTransport.name, "os-mdns");
  assert.equal(osMdnsTransport.schemaVersion, 1);
  assert.equal(Object.isFrozen(ALLOWED_MDNS_SERVICES), true);
  assert.deepEqual(ALLOWED_MDNS_SERVICES, [
    "_http._tcp",
    "_ipp._tcp",
    "_matter._tcp",
    "_airplay._tcp",
    "_raop._tcp",
    "_googlecast._tcp",
  ]);
  assert.match(osMdnsTransport.schemaText, /listServices/);
  assert.match(osMdnsTransport.schemaText, /watchServices/);

  assert.equal(assertAllowedMdnsService("  _HTTP._TCP  "), "_http._tcp");
  assert.equal(assertAllowedMdnsService("_Matter._Tcp"), "_matter._tcp");

  for (const invalid of ["*", "_http.*", "*.local", "_ssh._tcp", "_smb._tcp", "_services._dns-sd._udp", "", null, undefined]) {
    assert.throws(() => assertAllowedMdnsService(invalid), TypeError);
  }
});

test("parseDnsSdBrowseOutput parses dns-sd and avahi-browse while stripping IPs and hostnames", () => {
  const dnsSdSample = [
    "Browsing for _ipp._tcp.local.",
    "DATE: ---Sun 06 Dec 2026---",
    "12:30:01.000  ...STARTING...",
    "Timestamp     A/R    Flags  if Domain               Service Type         Instance Name",
    "12:30:01.100  Add        3  14 local.               _ipp._tcp.           Office Printer 192.168.1.42 (printer.local)",
    "12:30:01.150  Add        2  14 local.               _ipp._tcp.           Lab Copier [fe80::1ff:fe23:4567:890a%en0]",
    "12:30:01.200  Add        2  14 local.               _ipp._tcp.           Temp Printer 10.0.0.8",
    "12:30:01.250  Rmv        0  14 local.               _ipp._tcp.           Temp Printer 10.0.0.8",
    "12:30:01.300  Add        2  14 local.               _ssh._tcp.           Secret SSH Host",
  ].join("\n");

  const parsedDnsSd = parseDnsSdBrowseOutput(dnsSdSample, "_ipp._tcp");
  assert.equal(parsedDnsSd.length, 2);
  assert.equal(parsedDnsSd[0].name, "Office Printer");
  assert.equal(parsedDnsSd[0].serviceType, "_ipp._tcp");
  assert.equal(parsedDnsSd[0].domain, "local");
  assert.equal(Array.isArray(parsedDnsSd[0].capabilities), true);
  assert.equal(parsedDnsSd[1].name, "Lab Copier");
  assertNoRawIps(parsedDnsSd);
  assert.equal(JSON.stringify(parsedDnsSd).includes("printer.local"), false);

  const avahiParsable = [
    "+;eth0;IPv4;Studio\\032AirPlay\\032Display\\032192.168.10.5;_airplay._tcp;local",
    "=;eth0;IPv4;Studio\\032AirPlay\\032Display\\032192.168.10.5;_airplay._tcp;local;display.local;192.168.10.5;7000;\"txt\"",
    "+;eth0;IPv6;Bedroom\\032Speaker\\0322001:db8::1;_airplay._tcp;local",
    "+;eth0;IPv4;Other\\032Web\\032Box;_http._tcp;local",
  ].join("\n");

  const parsedAvahi = parseDnsSdBrowseOutput(avahiParsable, "_airplay._tcp");
  assert.equal(parsedAvahi.length, 2);
  assert.equal(parsedAvahi[0].name, "Studio AirPlay Display");
  assert.equal(parsedAvahi[1].name, "Bedroom Speaker");
  assertNoRawIps(parsedAvahi);
  assert.equal(JSON.stringify(parsedAvahi).includes("display.local"), false);
});

test("os-mdns listServices returns deterministic simulator devices and enforces IP redaction invariant", async () => {
  const expectedByService = {
    "_matter._tcp": "Matter Light Hub",
    "_airplay._tcp": "Studio AirPlay Display",
    "_ipp._tcp": "Office IPP Printer",
    "_http._tcp": "Local Dev Server",
  };

  for (const [serviceType, expectedName] of Object.entries(expectedByService)) {
    const res = await osMdnsTransport.call("listServices", { serviceType, mode: "simulator" });
    assert.equal(res.mode, "simulator");
    assert.equal(res.serviceType, serviceType);
    assert.equal(res.redactedIps, true);
    assert.equal(res.devices.length >= 1, true);
    assert.equal(res.devices[0].name, expectedName);
    assertNoRawIps(res);
  }

  await assert.rejects(
    () => osMdnsTransport.call("listServices", { serviceType: "_ssh._tcp", mode: "simulator" }),
    TypeError,
  );
});

test("os-mdns listServices native mock runs fixed-argv dns-sd / avahi-browse and handles fallback", async () => {
  const darwinCalls = [];
  const darwinTransport = createOsMdnsTransport({
    platform: "darwin",
    execImpl: async (cmd, args, opts) => {
      darwinCalls.push({ cmd, args, opts });
      // Simulate real dns-sd -B terminating via bounded timeout with collected stdout.
      const timeoutErr = new Error("Command timed out");
      timeoutErr.killed = true;
      timeoutErr.stdout = [
        "12:00:00.100  Add  2  14 local.  _http._tcp.  Build Dashboard 192.168.4.12 (macbook.local)",
        "12:00:00.120  Add  2  14 local.  _http._tcp.  Docs Preview ::ffff:10.1.2.3",
      ].join("\n");
      throw timeoutErr;
    },
  });

  const darwinRes = await darwinTransport.call("listServices", { serviceType: "_http._tcp", mode: "native" });
  assert.equal(darwinCalls.length, 1);
  assert.equal(darwinCalls[0].cmd, "dns-sd");
  assert.deepEqual(darwinCalls[0].args, ["-B", "_http._tcp", "local."]);
  assert.equal(darwinRes.mode, "native");
  assert.equal(darwinRes.redactedIps, true);
  assert.equal(darwinRes.devices.length, 2);
  assert.equal(darwinRes.devices[0].name, "Build Dashboard");
  assert.equal(darwinRes.devices[1].name, "Docs Preview");
  assertNoRawIps(darwinRes);

  const linuxCalls = [];
  const linuxTransport = createOsMdnsTransport({
    platform: "linux",
    execImpl: async (cmd, args) => {
      linuxCalls.push({ cmd, args });
      return {
        stdout: "+;eth0;IPv4;Matter\\032Light\\032Hub\\032fe80::1;_matter._tcp;local\n",
      };
    },
  });

  const linuxRes = await linuxTransport.call("listServices", { serviceType: "_matter._tcp", mode: "native" });
  assert.equal(linuxCalls[0].cmd, "avahi-browse");
  assert.deepEqual(linuxCalls[0].args, ["-p", "-t", "_matter._tcp"]);
  assert.equal(linuxRes.redactedIps, true);
  assert.equal(linuxRes.devices[0].name, "Matter Light Hub");
  assertNoRawIps(linuxRes);

  const failingTransport = createOsMdnsTransport({
    platform: "darwin",
    execImpl: async () => {
      throw Object.assign(new Error("spawn dns-sd ENOENT"), { code: "ENOENT" });
    },
  });
  const fallbackRes = await failingTransport.call("listServices", { serviceType: "_ipp._tcp", mode: "native" });
  assert.equal(fallbackRes.mode, "native");
  assert.equal(fallbackRes.redactedIps, true);
  assert.equal(fallbackRes.fallback, true);
  assert.deepEqual(fallbackRes.devices, []);
});

test("os-mdns watchServices emits discovered events and cleans up on stop() and AbortSignal", async () => {
  const events = [];
  const stop = osMdnsTransport.subscribe(
    "watchServices",
    { serviceType: "_matter._tcp", mode: "simulator", intervalMs: 250 },
    (evt) => events.push(evt),
  );

  assert.equal(events.length, 1);
  assert.equal(events[0].event, "discovered");
  assert.equal(events[0].mode, "simulator");
  assert.equal(events[0].serviceType, "_matter._tcp");
  assert.equal(events[0].redactedIps, true);
  assert.equal(typeof events[0].ts, "number");
  assert.equal(events[0].devices[0].name, "Matter Light Hub");
  assertNoRawIps(events[0]);

  stop();
  const countAfterStop = events.length;
  await new Promise((r) => setTimeout(r, 320));
  assert.equal(events.length, countAfterStop);

  // AbortSignal cleanup path
  const ac = new AbortController();
  const abortedEvents = [];
  osMdnsTransport.subscribe(
    "watchServices",
    { serviceType: "_airplay._tcp", mode: "simulator", intervalMs: 250 },
    (evt) => abortedEvents.push(evt),
    ac.signal,
  );
  assert.equal(abortedEvents.length, 1);
  ac.abort();
  await new Promise((r) => setTimeout(r, 320));
  assert.equal(abortedEvents.length, 1);

  assert.throws(
    () => osMdnsTransport.subscribe("watchServices", { serviceType: "*" }, () => {}),
    TypeError,
  );
});

// ---------------------------------------------------------------------------
// os-app-intents tests
// ---------------------------------------------------------------------------

test("os-app-intents exports metadata, constants, and lists built-in + capped sanitized shortcuts", async () => {
  assert.equal(osAppIntentsTransport.name, "os-app-intents");
  assert.equal(osAppIntentsTransport.schemaVersion, 1);
  assert.equal(APP_INTENTS_COOLDOWN_MS, 250);
  assert.equal(Object.isFrozen(ALLOWED_BUILTIN_ACTIONS), true);
  assert.deepEqual(ALLOWED_BUILTIN_ACTIONS, [
    "clipboard.copyConcealed",
    "calendar.readFreeBusyWindow",
    "quicklook.describeFileType",
    "shortcut.previewRun",
  ]);
  assert.match(osAppIntentsTransport.schemaText, /listActions/);
  assert.match(osAppIntentsTransport.schemaText, /invokeAction/);

  const shortcutLines = Array.from({ length: 28 }, (_, i) => `Shortcut-${i + 1}; $(bad)`);
  const calls = [];
  const transport = createOsAppIntentsTransport({
    platform: "darwin",
    execImpl: async (cmd, args) => {
      calls.push({ cmd, args });
      return { stdout: shortcutLines.join("\n") };
    },
  });

  const listed = await transport.call("listActions", { mode: "native" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "shortcuts");
  assert.deepEqual(calls[0].args, ["list"]);
  assert.equal(listed.shortcutsAvailable, true);

  const builtins = listed.actions.filter((a) => a.kind === "builtin");
  const shortcuts = listed.actions.filter((a) => a.kind === "shortcut");
  assert.equal(builtins.length, 4);
  assert.equal(shortcuts.length, 20);
  for (const action of listed.actions) {
    assert.equal(action.requiresUserActivation, true);
    assert.equal(typeof action.description, "string");
    assert.equal(action.actionId.includes(";"), false);
    assert.equal(action.actionId.includes("$"), false);
  }

  // Non-fatal fallback when shortcuts CLI is unavailable
  const fallbackTransport = createOsAppIntentsTransport({
    platform: "darwin",
    execImpl: async () => {
      throw new Error("spawn shortcuts ENOENT");
    },
  });
  const fallbackListed = await fallbackTransport.call("listActions", { mode: "native" });
  assert.equal(fallbackListed.shortcutsAvailable, false);
  assert.equal(fallbackListed.fallback, true);
  assert.equal(fallbackListed.actions.length, 4);
});

test("os-app-intents enforces userActivation, per-origin cooldown, and action allowlist", async () => {
  let now = 10_000;
  const transport = createOsAppIntentsTransport({
    platform: "darwin",
    nowFn: () => now,
    cooldownMs: 250,
  });

  // 1. userActivation required
  await assert.rejects(
    () =>
      transport.call(
        "invokeAction",
        { actionId: "calendar.readFreeBusyWindow", userActivation: false },
        { origin: "https://app.example" },
      ),
    (err) => err instanceof Error && err.code === "UserActivationRequired",
  );

  // 2. Rejects unsafe / arbitrary action IDs
  for (const unsafeAction of [
    "shell.exec",
    "os.runCommand",
    "shortcut:Run; rm -rf /",
    "shortcut:$(whoami)",
    "shortcut:../escape",
    "",
  ]) {
    assert.throws(
      () => assertAllowedActionId(unsafeAction),
      (err) => err instanceof TypeError && err.code === "ActionNotAllowed",
    );
    await assert.rejects(
      () =>
        transport.call(
          "invokeAction",
          { actionId: unsafeAction, userActivation: true },
          { origin: "https://app.example" },
        ),
      (err) => err instanceof TypeError && err.code === "ActionNotAllowed",
    );
  }

  // 3. First valid invocation succeeds
  const first = await transport.call(
    "invokeAction",
    { actionId: "quicklook.describeFileType", params: { filename: "/Users/alice/secret/report.pdf" }, userActivation: true },
    { origin: "https://app.example" },
  );
  assert.equal(first.ok, true);
  assert.equal(first.uti, "com.adobe.pdf");
  assert.equal(first.previewSupported, true);
  assert.equal(JSON.stringify(first).includes("/Users/alice"), false);

  // 4. Rapid repeat from same origin triggers RateLimited
  now += 100;
  await assert.rejects(
    () =>
      transport.call(
        "invokeAction",
        { actionId: "quicklook.describeFileType", params: { extension: "png" }, userActivation: true },
        { origin: "https://app.example" },
      ),
    (err) => err instanceof Error && err.code === "RateLimited",
  );

  // 5. Independent origin is not blocked by app.example's cooldown
  const otherOrigin = await transport.call(
    "invokeAction",
    { actionId: "quicklook.describeFileType", params: { mimeType: "model/vnd.usdz+zip" }, userActivation: true },
    { origin: "https://other.example" },
  );
  assert.equal(otherOrigin.ok, true);
  assert.equal(otherOrigin.uti, "com.pixar.universal-scene-description-mobile");

  // 6. Advancing past cooldown allows original origin again
  now += 200;
  const afterCooldown = await transport.call(
    "invokeAction",
    { actionId: "shortcut.previewRun", params: { shortcutName: "Focus Timer", input: { minutes: 25 } }, userActivation: true },
    { origin: "https://app.example" },
  );
  assert.equal(afterCooldown.ok, true);
  assert.equal(afterCooldown.previewOnly, true);
  assert.equal(afterCooldown.executed, false);
  assert.equal(afterCooldown.mutatedState, false);
  assert.equal(afterCooldown.targetActionId, "shortcut:Focus Timer");
  assert.deepEqual(afterCooldown.parameterSchema, [{ name: "minutes", type: "number", required: true }]);
});

test("os-app-intents handles calendar.readFreeBusyWindow and clipboard.copyConcealed safely", async () => {
  let now = 50_000;
  const transport = createOsAppIntentsTransport({
    platform: "darwin",
    nowFn: () => now,
    cooldownMs: 250,
  });

  const freeBusy = await transport.call(
    "invokeAction",
    {
      actionId: "calendar.readFreeBusyWindow",
      params: { date: "2026-12-06", startHour: 9, endHour: 12 },
      userActivation: true,
    },
    { origin: "https://cal.example" },
  );

  assert.equal(freeBusy.ok, true);
  assert.equal(freeBusy.date, "2026-12-06");
  assert.equal(freeBusy.zeroEventTitles, true);
  assert.equal(freeBusy.slots.length, 6);
  for (const slot of freeBusy.slots) {
    assert.deepEqual(Object.keys(slot).sort(), ["end", "start", "status"]);
    assert.equal(slot.status === "free" || slot.status === "busy", true);
  }
  assert.equal(freeBusy.slots[0].start, "09:00");
  assert.equal(freeBusy.slots[0].end, "09:30");

  now += 300;
  const concealedSample = "concealed-otp-sample-998877";
  const clip = await transport.call(
    "invokeAction",
    {
      actionId: "clipboard.copyConcealed",
      params: { text: concealedSample },
      userActivation: true,
    },
    { origin: "https://cal.example" },
  );

  assert.equal(clip.ok, true);
  assert.equal(clip.concealed, true);
  assert.equal(clip.transient, true);
  assert.equal(clip.length, concealedSample.length);
  assert.equal(JSON.stringify(clip).includes(concealedSample), false);
});

test("os-mdns and os-app-intents integrate cleanly with TransportRouter", async () => {
  const router = new TransportRouter({
    transports: [osMdnsTransport, createOsAppIntentsTransport({ cooldownMs: 0 })],
    allowedOrigins: ["https://demo.example"],
    autoConsent: true,
  });

  const mdns = await router.call("https://demo.example", "os-mdns", "listServices", {
    serviceType: "_matter._tcp",
    mode: "simulator",
  });
  assert.equal(mdns.redactedIps, true);
  assert.equal(mdns.devices[0].name, "Matter Light Hub");

  const clip = await router.call("https://demo.example", "os-app-intents", "invokeAction", {
    actionId: "clipboard.copyConcealed",
    params: { text: "one-time-code-123456" },
    userActivation: true,
  });
  assert.equal(clip.ok, true);
  assert.equal(clip.concealed, true);
  assert.equal(clip.length, 20);
});
