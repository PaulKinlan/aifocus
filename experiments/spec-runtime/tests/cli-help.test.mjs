import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseArgs } from "../src/cli.js";
import {
  formatDemoList,
  formatMainHelp,
  formatTopicHelp,
  formatTransportList,
  HELP_TOPICS,
  PKG_ROOT,
  resolveHelpTopic,
} from "../src/cli-help.js";

const execFileAsync = promisify(execFile);
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(THIS_DIR, "..");

async function runCli(args, extraEnv = {}) {
  try {
    const res = await execFileAsync(process.execPath, ["src/cli.js", ...args], {
      cwd: ROOT_DIR,
      env: { ...process.env, ...extraEnv },
    });
    return { code: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err) {
    return {
      code: Number.isInteger(err.code) ? err.code : 1,
      stdout: err.stdout || "",
      stderr: err.stderr || "",
    };
  }
}

test("parseArgs supports --flag=value, --flag value, env flags, help topics, and strict validation", () => {
  const defaults = parseArgs([], {});
  assert.equal(defaults.help, false);
  assert.equal(defaults.helpTopic, null);
  assert.equal(defaults.autoConsent, false);
  assert.equal(defaults.allowHostSynthesis, false);
  assert.equal(defaults.chromeForTesting, false);
  assert.equal(defaults.openWorkbench, false);
  assert.equal(defaults.demo, "index");
  assert.equal(defaults.port, 0);
  assert.deepEqual(defaults.errors, []);

  const envEnabled = parseArgs([], {
    SPEC_AUTO_GRANT: "1",
    SPEC_ALLOW_HOST_SYNTHESIS: "1",
    SPEC_CHROME_FOR_TESTING: "1",
  });
  assert.equal(envEnabled.autoConsent, true);
  assert.equal(envEnabled.grantBrowserPermissions, true);
  assert.equal(envEnabled.allowHostSynthesis, true);
  assert.equal(envEnabled.chromeForTesting, true);

  const cftAndWorkbench = parseArgs(["--cft", "--open-workbench"], {});
  assert.deepEqual(cftAndWorkbench.errors, []);
  assert.equal(cftAndWorkbench.chromeForTesting, true);
  assert.equal(cftAndWorkbench.openWorkbench, true);

  const cftLong = parseArgs(["--chrome-for-testing"], {});
  assert.deepEqual(cftLong.errors, []);
  assert.equal(cftLong.chromeForTesting, true);

  const spaceValues = parseArgs([
    "--provider", "google",
    "--model", "carbon",
    "--google-api", "generate-content",
    "--port", "49631",
    "--demo", "/window-api.html",
    "--target-url", "https://example.com/",
    "--allow-origin", "https://example.com",
    "--allow-origin=http://127.0.0.1:4173",
    "--list-demos",
    "--list-transports",
  ], {});
  assert.deepEqual(spaceValues.errors, []);
  assert.equal(spaceValues.provider, "google");
  assert.equal(spaceValues.model, "carbon");
  assert.equal(spaceValues.googleApi, "generateContent");
  assert.equal(spaceValues.port, 49631);
  assert.equal(spaceValues.demo, "window-api");
  assert.equal(spaceValues.targetUrl, "https://example.com/");
  assert.deepEqual(spaceValues.allowOrigins, ["https://example.com", "http://127.0.0.1:4173"]);
  assert.equal(spaceValues.listDemos, true);
  assert.equal(spaceValues.listTransports, true);

  const helpSpace = parseArgs(["--help", "models"], {});
  assert.equal(helpSpace.help, true);
  assert.equal(helpSpace.helpTopic, "models");
  assert.deepEqual(helpSpace.errors, []);

  const helpEq = parseArgs(["--help=transports"], {});
  assert.equal(helpEq.help, true);
  assert.equal(helpEq.helpTopic, "transports");

  const helpCmd = parseArgs(["help", "host-synthesis"], {});
  assert.equal(helpCmd.help, true);
  assert.equal(helpCmd.helpTopic, "host-synthesis");

  const badPort = parseArgs(["--port=99999"], {});
  assert.equal(badPort.errors.length, 1);
  assert.match(badPort.errors[0], /--port/);

  const badApi = parseArgs(["--google-api=invalid"], {});
  assert.equal(badApi.errors.length, 1);
  assert.match(badApi.errors[0], /--google-api/);

  const missingVal = parseArgs(["--demo", "--mock"], {});
  assert.equal(missingVal.errors.length, 1);
  assert.match(missingVal.errors[0], /Missing value for --demo/);

  const unknownFlag = parseArgs(["--not-a-real-flag"], {});
  assert.equal(unknownFlag.errors.length, 1);
  assert.match(unknownFlag.errors[0], /Unknown option: --not-a-real-flag/);
});

test("cli-help topic resolution, environment status, demo listing, and transport listing never leak values", () => {
  assert.equal(resolveHelpTopic("MODELS"), "models");
  assert.equal(resolveHelpTopic("host"), "host-synthesis");
  assert.equal(resolveHelpTopic("permissions"), "security");
  assert.equal(resolveHelpTopic("env"), "environment");
  assert.equal(resolveHelpTopic("ALL"), "all");
  assert.equal(resolveHelpTopic("nonexistent-topic"), null);

  const envSentinel = "dummy-test-sentinel-value-99";
  const envHelp = formatTopicHelp("environment", { env: { GEMINI_API_KEY: envSentinel } });
  assert.ok(envHelp);
  assert.match(envHelp, /GEMINI_API_KEY/);
  assert.match(envHelp, /\[set\]/);
  assert.equal(envHelp.includes(envSentinel), false);

  const mainHelp = formatMainHelp({ env: {} });
  assert.match(mainHelp, /--help \[topic\]/);
  assert.match(mainHelp, /--list-demos/);
  assert.match(mainHelp, /--list-transports/);
  assert.match(mainHelp, /--allow-host-synthesis/);
  assert.match(mainHelp, /--chrome-for-testing/);
  assert.match(mainHelp, /--open-workbench/);
  assert.match(mainHelp, /npm run demo/);

  const demosText = formatDemoList();
  for (const slug of ["index", "about", "idl-studio", "window-api", "primitive-lab", "spec-labs", "os-capabilities"]) {
    assert.match(demosText, new RegExp(slug));
  }

  const transportsText = formatTransportList();
  for (const name of ["ble-gatt", "macos-haptics", "win-shell-npu", "linux-portal-pipewire"]) {
    assert.match(transportsText, new RegExp(name));
  }

  assert.equal(ROOT_DIR, PKG_ROOT);
});

test("cli --help, -h, help, topic flags, and --list-* exit cleanly with expected sections", async () => {
  for (const argv of [["--help"], ["-h"], ["help"]]) {
    const res = await runCli(argv);
    assert.equal(res.code, 0, `expected exit 0 for ${argv.join(" ")}: ${res.stderr}`);
    assert.match(res.stdout, /USAGE/);
    assert.match(res.stdout, /--allow-host-synthesis/);
    assert.match(res.stdout, /--list-demos/);
    assert.match(res.stdout, /--list-transports/);
    for (const topic of HELP_TOPICS) {
      assert.match(res.stdout, new RegExp(topic.name));
    }
  }

  for (const topic of [...HELP_TOPICS.map((t) => t.name), "all"]) {
    const res = await runCli(["--help", topic]);
    assert.equal(res.code, 0, `expected exit 0 for --help ${topic}: ${res.stderr}`);
    assert.ok(res.stdout.length > 200, `topic ${topic} should have detailed content`);
  }

  const eqTopic = await runCli(["--help=origin-trial"]);
  assert.equal(eqTopic.code, 0);
  assert.match(eqTopic.stdout, /--target-url/);

  const demosRes = await runCli(["--list-demos"]);
  assert.equal(demosRes.code, 0);
  assert.match(demosRes.stdout, /window-api/);
  assert.match(demosRes.stdout, /primitive-lab/);

  const transportsRes = await runCli(["--list-transports"]);
  assert.equal(transportsRes.code, 0);
  assert.match(transportsRes.stdout, /18/);
  assert.match(transportsRes.stdout, /ble-gatt/);
  assert.match(transportsRes.stdout, /win-shell-npu/);
});

test("cli rejects unknown flags, unknown help topics, missing option values, and bad ports with exit code 2", async () => {
  const cases = [
    [["--not-a-flag"], /Unknown option: --not-a-flag/],
    [["--help", "nonexistent"], /Unknown help topic: nonexistent/],
    [["--demo"], /Missing value for --demo/],
    [["--port=99999"], /Invalid --port value/],
  ];

  for (const [argv, pattern] of cases) {
    const res = await runCli(argv);
    assert.equal(res.code, 2, `expected exit 2 for ${argv.join(" ")}`);
    assert.match(res.stderr, pattern);
    assert.match(res.stderr, /--help/);
  }
});
