// Preserve Node's spec diagnostics while emitting only test files observed to
// execute a non-skipped test. A file's wrapper pass (or import/parse failure)
// is not evidence that any test inside it ran (aifocus-73qr).
//
// Node exits 0 for a file that runs no test, so an emptied or fully skipped file
// would leave the gate green. Every test file named on the command line must run
// at least one test, or this reporter names it and fails the run.
import { spec } from "node:test/reporters";
import { compose } from "node:stream";
import path from "node:path";

export default async function* nodeTestEvidence(source) {
  const executed = new Set();
  const record = (filePath) => {
    if (!filePath) return;
    const file = path.relative(process.cwd(), filePath).replaceAll(path.sep, "/");
    if (file.startsWith("tests/") && file.endsWith(".test.mjs")) executed.add(file);
  };
  async function* observe() {
    for await (const event of source) {
      if ((event.type === "test:pass" || event.type === "test:fail") &&
          event.data.details?.type === "test" && event.data.entryFile &&
          !event.data.skip && !event.data.todo) {
        record(event.data.entryFile);
      } else if (event.type === "test:summary" && event.data.file &&
          ((event.data.counts?.passed ?? 0) + (event.data.counts?.failed ?? 0)) > 0) {
        record(event.data.file);
      }
      yield event;
    }
  }
  yield* compose(observe(), spec());
  for (const file of [...executed].sort()) yield `fast-gate: ran: ${file}\n`;
  const requested = process.argv.slice(1)
    .map((arg) => path.relative(process.cwd(), path.resolve(arg)).replaceAll(path.sep, "/"))
    .filter((file) => file.startsWith("tests/") && file.endsWith(".test.mjs"));
  const missing = requested.filter((file) => !executed.has(file));
  for (const file of missing) yield `fast-gate: FAIL ${file} ran no test\n`;
  if (missing.length) process.exitCode = 1;
}
