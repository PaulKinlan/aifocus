import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import {
  MAX_INPUT_BYTES,
  createOsLocalAiVisionTransport,
} from "../src/transports/os-local-ai-vision.js";
import {
  ALLOWED_FINDER_TAGS,
  createOsFileWorkspaceTransport,
} from "../src/transports/os-file-workspace.js";

describe("os-local-ai-vision transport", () => {
  it("reports capabilities with 8192-byte input cap", async () => {
    const transport = createOsLocalAiVisionTransport({ platform: "linux" });
    assert.equal(transport.name, "os-local-ai-vision");

    const caps = await transport.call("getCapabilities", {});
    assert.equal(caps.available, true);
    assert.equal(caps.platform, "linux");
    assert.equal(caps.maxInputBytes, 8192);
    assert.equal(caps.maxInputBytes, MAX_INPUT_BYTES);
    assert.deepEqual(caps.methods, [
      "getCapabilities",
      "analyzeText",
      "ocrSample",
      "translatePreview",
    ]);
    assert.equal(caps.nativeHelperAvailable, false);
    assert.equal(caps.backend, "js-deterministic-fallback");
  });

  it("enforces the 8192-byte UTF-8 input cap across analyzeText, ocrSample, and translatePreview", async () => {
    const transport = createOsLocalAiVisionTransport({ platform: "linux" });

    // Exactly 8192 UTF-8 bytes must succeed.
    const exactText = "a".repeat(MAX_INPUT_BYTES);
    const okRes = await transport.call("analyzeText", { text: exactText });
    assert.equal(okRes.available, true);
    assert.equal(okRes.summaryMetrics.byteLength, MAX_INPUT_BYTES);

    // 8193 ASCII bytes must fail with InputTooLarge.
    const overAscii = "a".repeat(MAX_INPUT_BYTES + 1);
    await assert.rejects(
      () => transport.call("analyzeText", { text: overAscii }),
      (err) => err?.code === "InputTooLarge" && err?.maxBytes === MAX_INPUT_BYTES,
    );

    // Multi-byte UTF-8 string whose character length <= 8192 but byte length > 8192 must also fail.
    const overUtf8 = "é".repeat(4097); // 8194 UTF-8 bytes
    assert.ok(overUtf8.length < MAX_INPUT_BYTES);
    assert.ok(Buffer.byteLength(overUtf8, "utf8") > MAX_INPUT_BYTES);
    await assert.rejects(
      () => transport.call("analyzeText", { text: overUtf8 }),
      (err) => err?.code === "InputTooLarge",
    );

    await assert.rejects(
      () => transport.call("ocrSample", { text: overAscii }),
      (err) => err?.code === "InputTooLarge",
    );

    await assert.rejects(
      () => transport.call("translatePreview", { text: overAscii, targetLocale: "es" }),
      (err) => err?.code === "InputTooLarge",
    );
  });

  it("analyzes text deterministically in JS fallback mode", async () => {
    const transport = createOsLocalAiVisionTransport({ platform: "linux" });
    const res = await transport.call("analyzeText", {
      text: "Quick local token test in London for Acme Labs. The runtime checks output.",
    });

    assert.equal(res.available, true);
    assert.equal(res.source, "js-deterministic-fallback");
    assert.equal(res.language, "en");
    assert.ok(res.confidence > 0.5 && res.confidence <= 1);
    assert.equal(res.sentenceCount, 2);
    assert.ok(res.tokenCount >= 12);
    assert.ok(Array.isArray(res.tokens) && res.tokens.length === res.tokenCount);
    assert.ok(Array.isArray(res.entities) && res.entities.length >= 1);
    assert.ok(res.entities.some((e) => e.text === "Acme Labs" && e.type === "OrganizationName"));
    assert.equal(res.summaryMetrics.wordCount, res.tokenCount);
    assert.equal(res.summaryMetrics.sentenceCount, 2);
  });

  it("uses compiled macos-vision helper output when available on darwin", async () => {
    let seenInput = "";
    const mockExec = async (_bin, _args, opts) => {
      seenInput = opts.input;
      return {
        stdout: JSON.stringify({
          available: true,
          platform: "darwin",
          language: "en",
          confidence: 0.9912,
          tokenCount: 5,
          sentenceCount: 1,
          tokens: [{ text: "Quick", lexicalClass: "Adjective", start: 0, end: 5 }],
          entities: [{ text: "WebIDL", type: "OrganizationName", start: 20, end: 26 }],
          summaryMetrics: { wordCount: 5, sentenceCount: 1, byteLength: 30, characterCount: 30 },
        }),
      };
    };

    const transport = createOsLocalAiVisionTransport({
      platform: "darwin",
      execImpl: mockExec,
      existsSyncImpl: () => true,
    });

    const caps = await transport.call("getCapabilities", {});
    assert.equal(caps.nativeHelperAvailable, true);
    assert.equal(caps.backend, "darwin-natural-language");

    const res = await transport.call("analyzeText", { text: "Quick local token test in WebIDL." });
    assert.equal(res.source, "macos-vision-helper");
    assert.equal(res.platform, "darwin");
    assert.equal(res.language, "en");
    assert.equal(res.tokenCount, 5);
    assert.ok(seenInput.includes("Quick local token test in WebIDL."));
  });

  it("returns deterministic OCR fixture results and inline OCR parsing", async () => {
    const transport = createOsLocalAiVisionTransport({ platform: "linux" });
    const fixtureRes = await transport.call("ocrSample", { sampleId: "spec-card" });

    assert.equal(fixtureRes.available, true);
    assert.equal(fixtureRes.sampleId, "spec-card");
    assert.equal(fixtureRes.mode, "fixture-ocr");
    assert.equal(fixtureRes.lineCount, 4);
    assert.equal(fixtureRes.blocks.length, 4);
    assert.ok(fixtureRes.text.includes("8192 UTF-8 bytes"));

    const inlineRes = await transport.call("ocrSample", {
      text: "Line one sample\nLine two sample",
      label: "Custom Capture",
    });
    assert.equal(inlineRes.mode, "inline-text-fixture");
    assert.equal(inlineRes.lineCount, 2);
    assert.equal(inlineRes.label, "Custom Capture");
  });

  it("produces offline translation previews with locale detection", async () => {
    const transport = createOsLocalAiVisionTransport({ platform: "linux" });
    const res = await transport.call("translatePreview", {
      text: "Hello world from local workspace file.",
      targetLocale: "es",
    });

    assert.equal(res.available, true);
    assert.equal(res.offline, true);
    assert.equal(res.mode, "local-preview");
    assert.equal(res.sourceLocale, "en");
    assert.equal(res.targetLocale, "es");
    assert.ok(res.translatedText.includes("Hola mundo"));
    assert.ok(res.matchedTerms >= 3);
  });

  it("emits status subscription events and stops after unsubscribe", async () => {
    const transport = createOsLocalAiVisionTransport({ platform: "linux" });
    const events = [];
    const unsubscribe = transport.subscribe("status", (ev) => {
      events.push(ev);
    });

    assert.equal(events.length, 1);
    assert.equal(events[0].phase, "subscribed");

    await transport.call("getCapabilities", {});
    assert.ok(events.some((ev) => ev.phase === "running" && ev.detail?.method === "getCapabilities"));
    assert.ok(events.some((ev) => ev.phase === "idle" && ev.detail?.method === "getCapabilities"));

    const countBeforeUnsub = events.length;
    unsubscribe();
    await transport.call("getCapabilities", {});
    assert.equal(events.length, countBeforeUnsub);
  });
});

describe("os-file-workspace transport", () => {
  const tempDirs = [];

  async function makeIsolatedDirs() {
    const workspaceDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "spec-runtime-ws-"));
    const outsideDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "spec-runtime-outside-"));
    tempDirs.push(workspaceDir, outsideDir);
    return { workspaceDir, outsideDir };
  }

  after(async () => {
    for (const dir of tempDirs) {
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects parent traversal, absolute paths, and symlink escapes with PathEscapeError", async () => {
    const { workspaceDir, outsideDir } = await makeIsolatedDirs();
    const transport = createOsFileWorkspaceTransport({ workspaceDir });
    assert.equal(transport.name, "os-file-workspace");

    // 1. Relative parent traversal
    await assert.rejects(
      () => transport.call("writeSampleFile", { path: "../escape.txt", content: "blocked" }),
      (err) => err?.code === "PathEscapeError",
    );
    await assert.rejects(
      () => transport.call("writeSampleFile", { path: "nested/../../escape.txt", content: "blocked" }),
      (err) => err?.code === "PathEscapeError",
    );

    // 2. Absolute path escape
    await assert.rejects(
      () => transport.call("describeQuickLook", { path: "/etc/passwd" }),
      (err) => err?.code === "PathEscapeError",
    );
    await assert.rejects(
      () => transport.call("writeSampleFile", { path: "/etc/passwd", content: "blocked" }),
      (err) => err?.code === "PathEscapeError",
    );

    // 3. Symlink escape to an outside file
    const outsideSecret = path.join(outsideDir, "secret.txt");
    await fs.promises.writeFile(outsideSecret, "outside-secret", "utf8");
    await fs.promises.symlink(outsideSecret, path.join(workspaceDir, "link-file.txt"));

    await assert.rejects(
      () => transport.call("describeQuickLook", { path: "link-file.txt" }),
      (err) => err?.code === "PathEscapeError",
    );
    await assert.rejects(
      () => transport.call("writeSampleFile", { path: "link-file.txt", content: "overwrite" }),
      (err) => err?.code === "PathEscapeError",
    );
    await assert.rejects(
      () => transport.call("setFinderTags", { path: "link-file.txt", tags: ["Red"] }),
      (err) => err?.code === "PathEscapeError",
    );
    await assert.rejects(
      () => transport.call("moveToTrash", { path: "link-file.txt" }),
      (err) => err?.code === "PathEscapeError",
    );

    // 4. Symlink escape to an outside directory
    await fs.promises.symlink(outsideDir, path.join(workspaceDir, "link-dir"));
    await assert.rejects(
      () => transport.call("writeSampleFile", { path: "link-dir/escaped.txt", content: "blocked" }),
      (err) => err?.code === "PathEscapeError",
    );

    // 5. Dangling symlink pointing outside jail
    await fs.promises.symlink(
      path.join(outsideDir, "future-escape.txt"),
      path.join(workspaceDir, "dangling-escape.txt"),
    );
    await assert.rejects(
      () => transport.call("writeSampleFile", { path: "dangling-escape.txt", content: "blocked" }),
      (err) => err?.code === "PathEscapeError",
    );

    // Ensure outside file remained untouched
    const secretAfter = await fs.promises.readFile(outsideSecret, "utf8");
    assert.equal(secretAfter, "outside-secret");
  });

  it("enforces ALLOWED_FINDER_TAGS allowlist", async () => {
    const { workspaceDir } = await makeIsolatedDirs();
    const transport = createOsFileWorkspaceTransport({ workspaceDir });

    assert.ok(Array.isArray(ALLOWED_FINDER_TAGS) && ALLOWED_FINDER_TAGS.length >= 7);
    await transport.call("writeSampleFile", { path: "notes/demo.md", content: "# Demo\nLine 2" });

    const okTags = await transport.call("setFinderTags", {
      path: "notes/demo.md",
      tags: ["Blue", "Work", "Blue"],
    });
    assert.deepEqual(okTags.tags, ["Blue", "Work"]);

    await assert.rejects(
      () => transport.call("setFinderTags", { path: "notes/demo.md", tags: ["NotAllowedTag"] }),
      (err) => err?.code === "InvalidFinderTag",
    );

    await assert.rejects(
      () => transport.call("writeSampleFile", { path: "notes/bad.txt", content: "x", tags: ["Injected"] }),
      (err) => err?.code === "InvalidFinderTag",
    );
  });

  it("supports writeSampleFile -> setFinderTags -> describeQuickLook -> moveToTrash -> restoreFromTrash and change subscriptions", async () => {
    const { workspaceDir } = await makeIsolatedDirs();
    const transport = createOsFileWorkspaceTransport({ workspaceDir });

    const changes = [];
    const unsubscribe = transport.subscribe("change", (ev) => {
      changes.push(ev);
    });

    // 1. writeSampleFile
    const written = await transport.call("writeSampleFile", {
      path: "drafts/spec-note.md",
      content: "# Spec Note\nLocal workspace sample line.\nThird line.",
    });
    assert.equal(written.path, "drafts/spec-note.md");
    assert.equal(written.created, true);
    assert.ok(written.sizeBytes > 0);

    // 2. setFinderTags
    const tagged = await transport.call("setFinderTags", {
      path: "drafts/spec-note.md",
      tags: ["Green", "Draft"],
    });
    assert.deepEqual(tagged.tags, ["Green", "Draft"]);

    // 3. describeQuickLook
    const ql = await transport.call("describeQuickLook", { path: "drafts/spec-note.md" });
    assert.equal(ql.path, "drafts/spec-note.md");
    assert.equal(ql.name, "spec-note.md");
    assert.equal(ql.extension, ".md");
    assert.equal(ql.mimeType, "text/markdown");
    assert.equal(ql.lineCount, 3);
    assert.deepEqual(ql.tags, ["Green", "Draft"]);
    assert.equal(ql.quickLookSupported, true);
    assert.ok(ql.previewText.includes("Local workspace sample line."));

    // 4. listWorkspace before trash
    const beforeTrash = await transport.call("listWorkspace", {});
    assert.equal(beforeTrash.count, 1);
    assert.equal(beforeTrash.trashCount, 0);
    assert.equal(beforeTrash.files[0].path, "drafts/spec-note.md");
    assert.deepEqual(beforeTrash.files[0].tags, ["Green", "Draft"]);

    // 5. moveToTrash
    const trashed = await transport.call("moveToTrash", { path: "drafts/spec-note.md" });
    assert.equal(trashed.trashed, true);
    assert.equal(trashed.originalPath, "drafts/spec-note.md");
    assert.ok(typeof trashed.trashId === "string" && trashed.trashId.length > 0);

    const duringTrash = await transport.call("listWorkspace", {});
    assert.equal(duringTrash.count, 0);
    assert.equal(duringTrash.trashCount, 1);
    assert.equal(duringTrash.trash[0].trashId, trashed.trashId);

    // 6. restoreFromTrash
    const restored = await transport.call("restoreFromTrash", { trashId: trashed.trashId });
    assert.equal(restored.restored, true);
    assert.equal(restored.path, "drafts/spec-note.md");
    assert.deepEqual(restored.tags, ["Green", "Draft"]);

    const afterRestore = await transport.call("listWorkspace", {});
    assert.equal(afterRestore.count, 1);
    assert.equal(afterRestore.trashCount, 0);
    assert.equal(afterRestore.files[0].path, "drafts/spec-note.md");
    assert.deepEqual(afterRestore.files[0].tags, ["Green", "Draft"]);

    // Verify change notifications
    assert.deepEqual(
      changes.map((c) => c.type),
      ["writeSampleFile", "setFinderTags", "moveToTrash", "restoreFromTrash"],
    );

    // Unsubscribe stops future notifications
    const countBeforeUnsub = changes.length;
    unsubscribe();
    await transport.call("writeSampleFile", { path: "drafts/extra.txt", content: "quiet" });
    assert.equal(changes.length, countBeforeUnsub);
  });
});
