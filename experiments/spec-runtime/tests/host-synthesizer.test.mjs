import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  ALLOWED_DNS_RECORD_TYPES,
  ALLOWED_PROCSYS_PREFIXES,
  BLOCKED_CLI_BINS,
  createHostPrimitiveContext,
  DEFAULT_RUNTIME_TRANSPORTS_DIR,
  redactNetworkPii,
  SAFE_CLI_ALLOWLIST,
} from "../src/host-primitives.js";
import {
  auditHostTransportSource,
  compileRuntimeTransport,
  deleteRuntimeTransportManifest,
  exportPermanentTransportModule,
  getRuntimeTransportManifest,
  HOST_TRANSPORT_TEMPLATES,
  listRuntimeTransportManifests,
  saveRuntimeTransportManifest,
  synthesizeHostTransport,
  validateHostTransportName,
  verifyHostTransport,
} from "../src/host-synthesizer.js";
import { TransportRouter } from "../src/transports/index.js";

const tempDirs = [];

function makeTempDir(prefix = "spec-host-synth-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Wave 7A: host-primitives", () => {
  it("exports deeply frozen allowlists, blocklists, proc/sys prefixes, and default cache dir", () => {
    assert.ok(Object.isFrozen(SAFE_CLI_ALLOWLIST));
    assert.ok(Object.isFrozen(SAFE_CLI_ALLOWLIST.darwin));
    assert.ok(Object.isFrozen(SAFE_CLI_ALLOWLIST.win32));
    assert.ok(Object.isFrozen(SAFE_CLI_ALLOWLIST.linux));
    assert.ok(Object.isFrozen(BLOCKED_CLI_BINS));
    assert.ok(Object.isFrozen(ALLOWED_PROCSYS_PREFIXES));
    assert.ok(SAFE_CLI_ALLOWLIST.darwin.includes("ioreg"));
    assert.ok(SAFE_CLI_ALLOWLIST.darwin.includes("diskutil"));
    assert.ok(SAFE_CLI_ALLOWLIST.win32.includes("systeminfo"));
    assert.ok(SAFE_CLI_ALLOWLIST.linux.includes("timedatectl"));
    assert.ok(BLOCKED_CLI_BINS.includes("bash"));
    assert.ok(BLOCKED_CLI_BINS.includes("osascript"));
    assert.ok(ALLOWED_PROCSYS_PREFIXES.includes("/proc/meminfo"));
    assert.ok(DEFAULT_RUNTIME_TRANSPORTS_DIR.endsWith(path.join(".cache", "runtime-transports")));
  });

  it("runAllowlistedCli blocks dangerous binaries, OS mismatches, and mutating flags with CliNotAllowed", async () => {
    const baseDir = makeTempDir();
    const calls = [];
    const ctx = createHostPrimitiveContext({
      transportName: "host-cli-test",
      platform: "darwin",
      baseDir,
      execImpl: async (bin, argv, opts) => {
        calls.push({ bin, argv, opts });
        return { stdout: "ok:" + "x".repeat(70_000), stderr: "" };
      },
    });

    for (const blocked of ["bash", "rm", "curl", "/bin/sh", "cmd.exe", "powershell", "python3", "node", "osascript"]) {
      await assert.rejects(
        () => ctx.runAllowlistedCli(blocked, ["-v"]),
        (err) => err?.code === "CliNotAllowed",
        `Expected CliNotAllowed for ${blocked}`,
      );
    }

    // Mutating flags on allowlisted binaries
    await assert.rejects(
      () => ctx.runAllowlistedCli("defaults", ["write", "-g", "Foo", "1"]),
      (err) => err?.code === "CliNotAllowed",
    );
    await assert.rejects(
      () => ctx.runAllowlistedCli("defaults", ["delete", "-g", "Foo"]),
      (err) => err?.code === "CliNotAllowed",
    );
    await assert.rejects(
      () => ctx.runAllowlistedCli("defaults", ["import", "-g", "/tmp/x.plist"]),
      (err) => err?.code === "CliNotAllowed",
    );
    await assert.rejects(
      () => ctx.runAllowlistedCli("diskutil", ["eraseDisk", "APFS", "Test", "disk9"]),
      (err) => err?.code === "CliNotAllowed",
    );
    await assert.rejects(
      () => ctx.runAllowlistedCli("shortcuts", ["run", "DeleteAll"]),
      (err) => err?.code === "CliNotAllowed",
    );
    await assert.rejects(
      () => ctx.runAllowlistedCli("networksetup", ["-setdnsservers", "Wi-Fi", "1.1.1.1"]),
      (err) => err?.code === "CliNotAllowed",
    );
    await assert.rejects(
      () => ctx.runAllowlistedCli("pmset", ["-a", "sleep", "0"]),
      (err) => err?.code === "CliNotAllowed",
    );

    // Cross-OS allowlist isolation (linux-only bin rejected on darwin)
    await assert.rejects(
      () => ctx.runAllowlistedCli("upower", ["-e"]),
      (err) => err?.code === "CliNotAllowed",
    );

    assert.equal(calls.length, 0);

    // Safe read-only invocations succeed and cap timeout (3000ms) + stdout (65536B)
    const readRes = await ctx.runAllowlistedCli("defaults", ["read", "-g", "AppleLocale"], { timeoutMs: 25_000 });
    assert.equal(readRes.ok, true);
    assert.equal(Buffer.byteLength(readRes.stdout, "utf8"), 65_536);
    assert.equal(calls[0].opts.timeout, 3000);
    assert.equal(calls[0].opts.shell, false);

    const diskRes = await ctx.runAllowlistedCli("diskutil", ["info", "/"]);
    assert.equal(diskRes.ok, true);
    const netRes = await ctx.runAllowlistedCli("networksetup", ["-listallhardwareports"]);
    assert.equal(netRes.ok, true);
    const netInfoRes = await ctx.runAllowlistedCli("networksetup", ["-getinfo", "Wi-Fi"]);
    assert.equal(netInfoRes.ok, true);
  });

  it("readProcSys blocks traversal and outside paths with PathEscapeError and caps reads at 16KB", async () => {
    const baseDir = makeTempDir();
    const ctx = createHostPrimitiveContext({
      transportName: "host-proc-test",
      platform: "linux",
      baseDir,
      readFileImpl: async () => "A".repeat(25_000),
    });

    await assert.rejects(
      () => ctx.readProcSys("/sys/class/power_supply/../../etc/passwd"),
      (err) => err?.code === "PathEscapeError",
    );
    await assert.rejects(
      () => ctx.readProcSys("/etc/passwd"),
      (err) => err?.code === "PathEscapeError",
    );
    await assert.rejects(
      () => ctx.readProcSys("/proc/self/environ"),
      (err) => err?.code === "PathEscapeError",
    );
    await assert.rejects(
      () => ctx.readProcSys("proc/meminfo"),
      (err) => err?.code === "PathEscapeError",
    );

    const mem = await ctx.readProcSys("/proc/meminfo");
    assert.equal(Buffer.byteLength(mem, "utf8"), 16_384);

    const bat = await ctx.readProcSys("/sys/class/power_supply/BAT0/capacity");
    assert.equal(Buffer.byteLength(bat, "utf8"), 16_384);
  });

  it("jailFs enforces strict confinement and blocks parent traversal and symlinks with PathEscapeError", () => {
    const baseDir = makeTempDir();
    const outsideDir = makeTempDir("spec-host-outside-");
    const secretFile = path.join(outsideDir, "secret.txt");
    fs.writeFileSync(secretFile, "top-secret-data", "utf8");

    const ctx = createHostPrimitiveContext({
      transportName: "host-jail-test",
      baseDir,
    });

    assert.deepEqual(ctx.jailFs.list(), []);
    const writeRes = ctx.jailFs.writeText("notes/info.txt", "hello-jail");
    assert.equal(writeRes.path, "notes/info.txt");
    assert.equal(ctx.jailFs.readText("notes/info.txt"), "hello-jail");
    assert.deepEqual(ctx.jailFs.list(), ["notes/info.txt"]);

    assert.throws(
      () => ctx.jailFs.readText("../state.json"),
      (err) => err?.code === "PathEscapeError",
    );
    assert.throws(
      () => ctx.jailFs.writeText("../../escape.txt", "nope"),
      (err) => err?.code === "PathEscapeError",
    );
    assert.throws(
      () => ctx.jailFs.readText("/etc/passwd"),
      (err) => err?.code === "PathEscapeError",
    );

    // Symlink escape attempt inside files/
    const symlinkPath = path.join(baseDir, "host-jail-test", "files", "escape-link.txt");
    fs.symlinkSync(secretFile, symlinkPath);
    assert.throws(
      () => ctx.jailFs.readText("escape-link.txt"),
      (err) => err?.code === "PathEscapeError",
    );
    assert.throws(
      () => ctx.jailFs.writeText("escape-link.txt", "overwrite"),
      (err) => err?.code === "PathEscapeError",
    );
    assert.equal(ctx.jailFs.list().includes("escape-link.txt"), false);
  });

  it("state, crypto, quantize, requireUserActivation, enforceCooldown, and redactNetworkPii enforce invariants", () => {
    const baseDir = makeTempDir();
    let fakeNow = 1_700_000_000_000;
    const ctx = createHostPrimitiveContext({
      transportName: "host-helpers-test",
      baseDir,
      nowFn: () => fakeNow,
    });

    // state persistence + 256KB cap
    ctx.state.set("counter", { count: 3 });
    assert.deepEqual(ctx.state.get("counter"), { count: 3 });
    assert.deepEqual(ctx.state.getAll(), { counter: { count: 3 } });
    assert.ok(fs.existsSync(path.join(baseDir, "host-helpers-test", "state.json")));
    assert.throws(
      () => ctx.state.set("huge", "Z".repeat(300_000)),
      (err) => err?.code === "StateLimitExceeded",
    );

    // crypto sha256Hex + verifiable P-256 ES256 signature
    assert.equal(
      ctx.crypto.sha256Hex("spec-runtime"),
      crypto.createHash("sha256").update("spec-runtime").digest("hex"),
    );
    const signed = ctx.crypto.signOriginChallenge("https://app.example", "nonce-12345");
    assert.equal(signed.algorithm, "ES256");
    assert.equal(signed.publicKeyJwk.crv, "P-256");
    assert.equal(signed.publicKeyJwk.d, undefined);
    const pubKey = crypto.createPublicKey({ key: signed.publicKeyJwk, format: "jwk" });
    const verified = crypto.verify(
      "sha256",
      Buffer.from(signed.payload, "utf8"),
      { key: pubKey, dsaEncoding: "der" },
      Buffer.from(signed.signature, "base64url"),
    );
    assert.equal(verified, true);

    // quantize
    assert.equal(ctx.quantize(87, [50, 75, 85, 90, 100]), 85);
    assert.equal(ctx.quantize(93, [50, 75, 85, 90, 100]), 95 - 5); // 90 is closer than 100

    // requireUserActivation
    assert.throws(
      () => ctx.requireUserActivation({}),
      (err) => err?.code === "UserActivationRequired",
    );
    assert.equal(ctx.requireUserActivation({ userActivation: true }), true);

    // enforceCooldown
    const cd1 = ctx.enforceCooldown("probe", 500);
    assert.equal(cd1.ok, true);
    fakeNow += 200;
    assert.throws(
      () => ctx.enforceCooldown("probe", 500),
      (err) => err?.code === "CooldownActive",
    );
    fakeNow += 350;
    const cd2 = ctx.enforceCooldown("probe", 500);
    assert.equal(cd2.ok, true);

    // redactNetworkPii
    const sample = [
      "Time: 14:22:09",
      "IPv4: 192.168.1.42/24",
      "IPv6: fe80::1ff:fe23:4567:890a%en0 and 2001:0db8:85a3:0000:0000:8a2e:0370:7334",
      "MAC: aa:bb:cc:dd:ee:ff",
      "SSID: CorpSecretWifi-5G",
    ].join("\n");
    const redacted = redactNetworkPii(sample);
    assert.ok(redacted.includes("14:22:09"), "Timestamps should not be clobbered");
    assert.ok(!redacted.includes("192.168.1.42"));
    assert.ok(!redacted.includes("fe80::1ff:fe23:4567:890a"));
    assert.ok(!redacted.includes("2001:0db8:85a3"));
    assert.ok(!redacted.includes("aa:bb:cc:dd:ee:ff"));
    assert.ok(!redacted.includes("CorpSecretWifi-5G"));
    assert.ok(redacted.includes("[REDACTED_IPV4]"));
    assert.ok(redacted.includes("[REDACTED_IPV6]"));
    assert.ok(redacted.includes("[REDACTED_MAC]"));
    assert.ok(redacted.includes("[REDACTED_SSID]"));
  });

  it("ctx.dns.lookup resolves allowlisted records via dnsImpl, rejects invalid hostnames/types, and wraps DNS errors cleanly", async () => {
    const baseDir = makeTempDir();
    assert.deepEqual(ALLOWED_DNS_RECORD_TYPES, ["A", "AAAA", "TXT", "MX"]);

    const mockDns = {
      async resolve4(host) {
        if (host === "nxdomain.example") {
          const err = new Error("queryA ENOTFOUND nxdomain.example");
          err.code = "ENOTFOUND";
          throw err;
        }
        return ["93.184.216.34"];
      },
      async resolve6() {
        return ["2606:2800:220:1:248:1893:25c8:1946"];
      },
      async resolveTxt() {
        return [["v=spf1 ", "include:_spf.example.com ~all"]];
      },
      async resolveMx() {
        return [{ exchange: "mail.example.com", priority: 10 }];
      },
    };

    const ctx = createHostPrimitiveContext({
      transportName: "host-dns-prim-test",
      baseDir,
      dnsImpl: mockDns,
      nowFn: () => 1_700_000_001_000,
    });

    const aRes = await ctx.dns.lookup("Example.COM", { recordType: "A" });
    assert.deepEqual(aRes, {
      hostname: "example.com",
      recordType: "A",
      records: ["93.184.216.34"],
      measuredAt: 1_700_000_001_000,
    });

    const aaaaRes = await ctx.dns.lookup("example.com", { recordType: "aaaa" });
    assert.equal(aaaaRes.recordType, "AAAA");
    assert.deepEqual(aaaaRes.records, ["2606:2800:220:1:248:1893:25c8:1946"]);

    const txtRes = await ctx.dns.lookup("example.com", { recordType: "TXT" });
    assert.deepEqual(txtRes.records, ["v=spf1 include:_spf.example.com ~all"]);

    const mxRes = await ctx.dns.lookup("example.com", { recordType: "MX" });
    assert.deepEqual(mxRes.records, [{ exchange: "mail.example.com", priority: 10 }]);

    // DNS errors are wrapped cleanly without throwing
    const errRes = await ctx.dns.lookup("nxdomain.example", { recordType: "A" });
    assert.equal(errRes.hostname, "nxdomain.example");
    assert.deepEqual(errRes.records, []);
    assert.equal(errRes.error, "ENOTFOUND");

    // InvalidHostname rejection on IPs, schemes, whitespace, control chars, single-label, empty, overlong
    const invalidHosts = [
      "",
      "   ",
      "localhost",
      "127.0.0.1",
      "192.168.1.1",
      "::1",
      "https://example.com",
      "http://example.com/path",
      "example.com ",
      "bad host.com",
      "example.com\n",
      `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(20)}.com`,
    ];
    for (const badHost of invalidHosts) {
      await assert.rejects(
        () => ctx.dns.lookup(badHost, { recordType: "A" }),
        (err) => err?.code === "InvalidHostname",
        `Expected InvalidHostname for '${badHost}'`,
      );
    }

    // InvalidRecordType rejection
    for (const badType of ["ANY", "AXFR", "SRV", "CNAME", "PTR", ""]) {
      await assert.rejects(
        () => ctx.dns.lookup("example.com", { recordType: badType }),
        (err) => err?.code === "InvalidRecordType",
        `Expected InvalidRecordType for '${badType}'`,
      );
    }
  });
});

describe("Wave 7A: host-synthesizer", () => {
  it("validates host transport names strictly against /^host-[a-z0-9][a-z0-9-]{1,48}$/", () => {
    assert.equal(validateHostTransportName("host-battery-health"), "host-battery-health");
    assert.equal(validateHostTransportName("host-a1"), "host-a1");

    for (const invalid of ["battery-health", "host-", "host-A", "host-../etc", "host-a", "host-" + "a".repeat(60), ""]) {
      assert.throws(
        () => validateHostTransportName(invalid),
        (err) => err?.code === "InvalidHostTransportName",
        `Expected InvalidHostTransportName for '${invalid}'`,
      );
    }
  });

  it("auditHostTransportSource blocks all forbidden tokens and accepts clean factories", () => {
    const forbiddenSnippets = [
      'const cp = require("child_process");',
      'const fs = await import("node:fs");',
      'const env = process.env;',
      'import net from "node:net";',
      'import http from "node:http";',
      'await fetch("https://example.com");',
      'eval("1+1");',
      'new Function("return 1")();',
      'globalThis.x = 1;',
      '({}).__proto__.polluted = true;',
      '({}).constructor.constructor("return 1")();',
    ];

    for (const snippet of forbiddenSnippets) {
      const res = auditHostTransportSource(`(ctx) => { ${snippet} return {}; }`);
      assert.equal(res.ok, false, `Expected static audit failure for: ${snippet}`);
      assert.ok(res.violations.length > 0);
    }

    for (const tpl of Object.values(HOST_TRANSPORT_TEMPLATES)) {
      const res = auditHostTransportSource(tpl.code);
      assert.equal(res.ok, true, `Template ${tpl.id} should pass audit: ${JSON.stringify(res.violations)}`);
    }
  });

  it("synthesizes all 4 built-in templates and custom capabilities (including omitted name and DNS ideas) in offline --mock mode and passes 3-OS verification", async () => {
    assert.deepEqual(
      Object.keys(HOST_TRANSPORT_TEMPLATES).sort(),
      ["host-battery-health", "host-disk-pressure", "host-dns-lookup", "host-system-locale"],
    );

    for (const templateId of ["host-battery-health", "host-system-locale", "host-disk-pressure", "host-dns-lookup"]) {
      const out = await synthesizeHostTransport({
        templateId,
        llmOptions: { mock: true },
      });
      assert.equal(out.provider, "mock");
      assert.equal(out.manifest.name, templateId);
      assert.equal(out.audit.ok, true);
      assert.equal(out.verification.ok, true);
      assert.deepEqual(Object.keys(out.verification.platformResults).sort(), ["darwin", "linux", "win32"]);
      for (const plat of ["darwin", "win32", "linux"]) {
        assert.equal(out.verification.platformResults[plat].ok, true);
        assert.ok(out.verification.platformResults[plat].methodsTested.length > 0);
      }
    }

    // Custom capability builder with WebIDL methods
    const custom = await synthesizeHostTransport({
      name: "host-custom-telemetry",
      description: "Custom cross-platform telemetry capability",
      webidl: `
        interface HostCustomTelemetry {
          Promise<object> readTelemetry();
          Promise<object> setThreshold(optional object args);
        };
      `,
      llmOptions: { mock: true },
    });
    assert.equal(custom.manifest.name, "host-custom-telemetry");
    assert.deepEqual(custom.manifest.methods, ["readTelemetry", "setThreshold"]);
    assert.equal(custom.verification.ok, true);
    assert.equal(custom.verification.platformResults.darwin.ok, true);
    assert.equal(custom.verification.platformResults.win32.ok, true);
    assert.equal(custom.verification.platformResults.linux.ok, true);

    // Free-form custom idea with name omitted (auto-derives valid host-<slug> and recognizes DNS lookup)
    const unnamedDns = await synthesizeHostTransport({
      description: "Bounded DNS record lookup for A and MX records",
      llmOptions: { mock: true },
    });
    assert.match(unnamedDns.manifest.name, /^host-[a-z0-9][a-z0-9-]{1,48}$/);
    assert.deepEqual(unnamedDns.manifest.methods, ["lookup"]);
    assert.equal(unnamedDns.verification.ok, true);
    assert.equal(unnamedDns.verification.platformResults.darwin.ok, true);
    assert.equal(unnamedDns.verification.platformResults.win32.ok, true);
    assert.equal(unnamedDns.verification.platformResults.linux.ok, true);

    // Free-form non-DNS idea with name omitted
    const unnamedCustom = await synthesizeHostTransport({
      description: "Read local fan speed and thermal curve profile",
      llmOptions: { mock: true },
    });
    assert.match(unnamedCustom.manifest.name, /^host-[a-z0-9][a-z0-9-]{1,48}$/);
    assert.equal(unnamedCustom.verification.ok, true);
  });

  it("verifies and compiles host-dns-lookup across 3 OSes and executes lookup via compileRuntimeTransport", async () => {
    const baseDir = makeTempDir();
    const synth = await synthesizeHostTransport({
      templateId: "host-dns-lookup",
      llmOptions: { mock: true },
    });

    const verification = await verifyHostTransport(synth.manifest, {
      testPlatforms: ["darwin", "win32", "linux"],
    });
    assert.equal(verification.ok, true);
    assert.equal(verification.platformResults.darwin.nominalResults.lookup.source, "host-dns");
    assert.equal(verification.platformResults.darwin.fallbackResults.lookup.source, "fallback");
    assert.equal(verification.platformResults.win32.nominalResults.lookup.platform, "win32");
    assert.equal(verification.platformResults.linux.nominalResults.lookup.platform, "linux");

    const compiled = compileRuntimeTransport(synth.manifest, {
      platform: "linux",
      baseDir,
      dnsImpl: {
        async resolve4() {
          return ["198.51.100.7"];
        },
        async resolve6() {
          return ["2001:db8::7"];
        },
        async resolveTxt() {
          return [["txt-token=ok"]];
        },
        async resolveMx() {
          return [{ exchange: "mx1.example.org", priority: 5 }];
        },
      },
    });

    try {
      const aRes = await compiled.call("lookup", { hostname: "example.org", recordType: "A" });
      assert.equal(aRes.hostname, "example.org");
      assert.equal(aRes.recordType, "A");
      assert.deepEqual(aRes.records, ["198.51.100.7"]);
      assert.equal(aRes.platform, "linux");
      assert.equal(aRes.source, "host-dns");

      const mxRes = await compiled.call("lookup", { hostname: "example.org", recordType: "MX" });
      assert.deepEqual(mxRes.records, [{ exchange: "mx1.example.org", priority: 5 }]);

      await assert.rejects(
        () => compiled.call("lookup", { hostname: "127.0.0.1", recordType: "A" }),
        (err) => err?.code === "InvalidHostname",
      );
      await assert.rejects(
        () => compiled.call("lookup", { hostname: "example.org", recordType: "ANY" }),
        (err) => err?.code === "InvalidRecordType",
      );
    } finally {
      compiled.close();
    }
  });

  it("verifyHostTransport rejects transports that fail fallback or leak forbidden APIs", async () => {
    const brokenManifest = {
      name: "host-broken-probe",
      code: `(ctx) => ({
        name: "host-broken-probe",
        schemaVersion: 1,
        description: "Broken transport without fallback",
        methods: ["readData"],
        schemaText: 'call("host-broken-probe", "readData", {}) -> Promise<object>',
        async call(method) {
          if (ctx.platform.isDarwin) {
            return await ctx.runAllowlistedCli("sw_vers", []);
          }
          if (ctx.platform.isLinux) {
            return await ctx.runAllowlistedCli("uname", ["-sr"]);
          }
          return await ctx.runAllowlistedCli("systeminfo", []);
        }
      })`,
    };

    const res = await verifyHostTransport(brokenManifest, { testPlatforms: ["darwin", "win32", "linux"] });
    assert.equal(res.ok, false);
    assert.equal(res.platformResults.darwin.ok, false);
    assert.equal(res.platformResults.win32.ok, false);
    assert.equal(res.platformResults.linux.ok, false);
  });

  it("compileRuntimeTransport produces a live TransportRouter-compatible transport inside node:vm", async () => {
    const baseDir = makeTempDir();
    const synth = await synthesizeHostTransport({
      templateId: "host-battery-health",
      llmOptions: { mock: true },
    });

    const compiled = compileRuntimeTransport(synth.manifest, {
      platform: "darwin",
      baseDir,
      execImpl: async (bin) => {
        if (bin === "ioreg") {
          return {
            stdout: '"CycleCount" = 48\n"DesignCapacity" = 5000\n"AppleRawMaxCapacity" = 4850\n"IsCharging" = Yes\n"ExternalConnected" = Yes\n',
            stderr: "",
          };
        }
        return { stdout: "", stderr: "" };
      },
    });

    try {
      assert.equal(compiled.name, "host-battery-health");
      assert.equal(compiled.runtimeSynthesized, true);

      // Invoke directly
      const direct = await compiled.call("readBatteryHealth", {});
      assert.equal(direct.available, true);
      assert.equal(direct.platform, "darwin");
      assert.equal(direct.healthPercent, 95);
      assert.equal(direct.cycleCountBucket, 50);
      assert.equal(direct.condition, "normal");
      assert.equal(direct.charging, true);

      // Invoke through TransportRouter
      const router = new TransportRouter({
        transports: [compiled],
        allowedOrigins: ["https://demo.local"],
        autoConsent: true,
      });
      const routed = await router.call("https://demo.local", "host-battery-health", "readBatteryHealth", {});
      assert.equal(routed.available, true);
      assert.equal(routed.quantized, true);

      // Subscription + AbortSignal teardown
      const events = [];
      const ac = new AbortController();
      const stop = compiled.subscribe("watch", { intervalMs: 500 }, (evt) => events.push(evt), ac.signal);
      await new Promise((r) => setTimeout(r, 40));
      ac.abort();
      stop();
      assert.ok(events.length >= 1);
      router.closeAll();
    } finally {
      compiled.close();
    }

    // Refuses to compile unaudited source
    assert.throws(
      () =>
        compileRuntimeTransport({
          name: "host-evil-code",
          code: `(ctx) => { const p = process; return { name: "host-evil-code" }; }`,
        }),
      (err) => err?.code === "HostTransportAuditFailed",
    );
  });

  it("supports disk CRUD and exportPermanentTransportModule renders valid ES module source", async () => {
    const baseDir = makeTempDir();
    const s1 = await synthesizeHostTransport({ templateId: "host-battery-health", llmOptions: { mock: true } });
    const s2 = await synthesizeHostTransport({ templateId: "host-disk-pressure", llmOptions: { mock: true } });

    assert.deepEqual(listRuntimeTransportManifests(baseDir), []);
    assert.equal(getRuntimeTransportManifest("host-battery-health", baseDir), null);

    const saved1 = saveRuntimeTransportManifest(s1.manifest, baseDir);
    const saved2 = saveRuntimeTransportManifest(s2.manifest, { baseDir });
    assert.equal(saved1.name, "host-battery-health");
    assert.equal(saved2.name, "host-disk-pressure");

    const fetched = getRuntimeTransportManifest("host-battery-health", baseDir);
    assert.equal(fetched.name, "host-battery-health");
    assert.equal(fetched.code, s1.manifest.code);

    const listed = listRuntimeTransportManifests({ baseDir });
    assert.deepEqual(
      listed.map((m) => m.name),
      ["host-battery-health", "host-disk-pressure"],
    );

    const deleted = deleteRuntimeTransportManifest("host-disk-pressure", baseDir);
    assert.equal(deleted, true);
    assert.equal(deleteRuntimeTransportManifest("host-disk-pressure", baseDir), false);
    assert.deepEqual(
      listRuntimeTransportManifests(baseDir).map((m) => m.name),
      ["host-battery-health"],
    );

    // Export standalone ES module and syntax-check with node --check --input-type=module
    const moduleCode = exportPermanentTransportModule(saved1);
    assert.ok(moduleCode.includes('import { createHostPrimitiveContext } from "../host-primitives.js";'));
    assert.ok(moduleCode.includes("export function createHostBatteryHealthTransport("));
    assert.ok(moduleCode.includes("export const hostBatteryHealthTransport = createHostBatteryHealthTransport();"));
    assert.ok(moduleCode.includes("export default hostBatteryHealthTransport;"));

    execFileSync(process.execPath, ["--check", "--input-type=module"], {
      input: moduleCode,
      encoding: "utf8",
    });
  });
});
