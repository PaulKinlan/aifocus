import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_HELPER_BIN = path.join(ROOT, ".cache", "bin", "macos-vision");

export const MAX_INPUT_BYTES = 8192;

export const OCR_FIXTURES = Object.freeze({
  "spec-card": Object.freeze({
    id: "spec-card",
    label: "WebIDL Spec Summary Card",
    lines: Object.freeze([
      "SPEC-RUNTIME LOCAL VISION FIXTURE",
      "Interface: LocalTextAnalyzer",
      "Input Cap: 8192 UTF-8 bytes",
      "Status: Offline deterministic fixture",
    ]),
  }),
  receipt: Object.freeze({
    id: "receipt",
    label: "Sample Hardware Lab Receipt",
    lines: Object.freeze([
      "ACME HARDWARE LABS",
      "Item: USB-C Logic Probe x1   24.00",
      "Item: Shielded Cable 1m x2   12.50",
      "Total USD: 36.50",
    ]),
  }),
  "terminal-log": Object.freeze({
    id: "terminal-log",
    label: "Build Output Capture",
    lines: Object.freeze([
      "[build] swiftc -O helpers/macos-vision.swift",
      "[check] 0 warnings, 0 errors",
      "[runtime] transport=os-local-ai-vision mode=ready",
    ]),
  }),
});

const STOPWORD_SETS = {
  en: new Set([
    "the", "and", "in", "of", "to", "is", "for", "with", "on", "that", "this", "are", "from", "by", "as", "an", "be",
  ]),
  es: new Set([
    "el", "la", "los", "las", "de", "que", "en", "para", "con", "por", "una", "uno", "del", "es", "son", "como",
  ]),
  fr: new Set([
    "le", "la", "les", "de", "des", "et", "en", "pour", "avec", "dans", "sur", "est", "sont", "une", "du", "par",
  ]),
  de: new Set([
    "der", "die", "das", "und", "in", "zu", "den", "von", "mit", "ist", "sind", "ein", "eine", "auf", "nicht", "fuer",
  ]),
  pt: new Set([
    "de", "da", "do", "em", "para", "com", "uma", "por", "como", "mais", "dos", "das", "nao", "que", "os", "as",
  ]),
};

const DETERMINERS = new Set(["the", "a", "an", "this", "that", "these", "those", "el", "la", "le", "der", "die", "das"]);
const PREPOSITIONS = new Set(["in", "on", "at", "by", "for", "with", "from", "to", "of", "into", "over", "under"]);
const CONJUNCTIONS = new Set(["and", "or", "but", "nor", "yet", "so", "while", "if", "because"]);
const PRONOUNS = new Set(["i", "you", "he", "she", "it", "we", "they", "me", "us", "them"]);
const COMMON_VERBS = new Set([
  "is", "are", "was", "were", "be", "has", "have", "run", "runs", "test", "tests", "parse", "parses",
  "read", "reads", "write", "writes", "build", "builds", "check", "checks", "emit", "emits",
]);
const ORG_SUFFIXES = new Set(["inc", "corp", "labs", "foundation", "org", "w3c", "ieee", "llc", "ltd", "systems", "group"]);
const PLACE_PRECEDERS = new Set(["in", "at", "from", "near", "to"]);

const TRANSLATION_LEXICONS = Object.freeze({
  es: Object.freeze({
    hello: "hola",
    world: "mundo",
    quick: "rapido",
    local: "local",
    token: "token",
    test: "prueba",
    in: "en",
    file: "archivo",
    workspace: "espacio-de-trabajo",
    status: "estado",
    ready: "listo",
    summary: "resumen",
    text: "texto",
    input: "entrada",
    output: "salida",
    system: "sistema",
    preview: "vista-previa",
    workbench: "banco-de-trabajo",
  }),
  fr: Object.freeze({
    hello: "bonjour",
    world: "monde",
    quick: "rapide",
    local: "local",
    token: "jeton",
    test: "test",
    in: "dans",
    file: "fichier",
    workspace: "espace-de-travail",
    status: "statut",
    ready: "pret",
    summary: "resume",
    text: "texte",
    input: "entree",
    output: "sortie",
    system: "systeme",
    preview: "apercu",
    workbench: "etabli",
  }),
  de: Object.freeze({
    hello: "hallo",
    world: "welt",
    quick: "schnell",
    local: "lokal",
    token: "token",
    test: "test",
    in: "in",
    file: "datei",
    workspace: "arbeitsbereich",
    status: "status",
    ready: "bereit",
    summary: "zusammenfassung",
    text: "text",
    input: "eingabe",
    output: "ausgabe",
    system: "system",
    preview: "vorschau",
    workbench: "werkbank",
  }),
  ja: Object.freeze({
    hello: "konnichiwa",
    world: "sekai",
    quick: "kousoku",
    local: "rokaru",
    token: "tokun",
    test: "tesuto",
    file: "fairu",
    workspace: "wakusupesu",
    status: "sutetasu",
    ready: "junbi-kanryo",
    summary: "youyaku",
    text: "tekisuto",
    input: "nyuryoku",
    output: "shutsuryoku",
    system: "shisutemu",
    preview: "purebyu",
  }),
  en: Object.freeze({
    hola: "hello",
    mundo: "world",
    bonjour: "hello",
    monde: "world",
    hallo: "hello",
    welt: "world",
    prueba: "test",
    archivo: "file",
    fichier: "file",
    datei: "file",
    texto: "text",
    texte: "text",
  }),
});

export function assertInputWithinLimit(value, fieldName = "text") {
  const str = String(value ?? "");
  const byteLength = Buffer.byteLength(str, "utf8");
  if (byteLength > MAX_INPUT_BYTES) {
    const err = new Error(
      `InputTooLarge: '${fieldName}' is ${byteLength} UTF-8 bytes, exceeding the ${MAX_INPUT_BYTES}-byte limit`,
    );
    err.code = "InputTooLarge";
    err.maxBytes = MAX_INPUT_BYTES;
    err.actualBytes = byteLength;
    throw err;
  }
  return { text: str, byteLength };
}

function detectLanguageHeuristic(text, lowerWords) {
  if (!text.trim()) {
    return { language: "und", confidence: 0 };
  }
  if (/[\u3040-\u30ff]/.test(text)) {
    return { language: "ja", confidence: 0.92 };
  }
  if (/[\uac00-\ud7af]/.test(text)) {
    return { language: "ko", confidence: 0.92 };
  }
  if (/[\u4e00-\u9fff]/.test(text)) {
    return { language: "zh", confidence: 0.88 };
  }
  if (/[\u0400-\u04ff]/.test(text)) {
    return { language: "ru", confidence: 0.9 };
  }
  if (/[\u0600-\u06ff]/.test(text)) {
    return { language: "ar", confidence: 0.9 };
  }
  if (/[\u0900-\u097f]/.test(text)) {
    return { language: "hi", confidence: 0.9 };
  }

  let bestLang = "en";
  let bestHits = 0;
  let totalHits = 0;
  for (const [lang, stopwords] of Object.entries(STOPWORD_SETS)) {
    let hits = 0;
    for (const w of lowerWords) {
      if (stopwords.has(w)) hits += 1;
    }
    totalHits += hits;
    if (hits > bestHits) {
      bestHits = hits;
      bestLang = lang;
    }
  }

  if (lowerWords.length === 0) {
    return { language: "und", confidence: 0 };
  }
  if (bestHits === 0) {
    return { language: "en", confidence: 0.55 };
  }
  const ratio = bestHits / Math.max(1, totalHits);
  const confidence = Math.round(Math.min(0.95, 0.55 + ratio * 0.4) * 10000) / 10000;
  return { language: bestLang, confidence };
}

function classifyLexicalToken(word) {
  if (/^\d+(?:[.,]\d+)?$/.test(word)) return "Number";
  const lower = word.toLowerCase();
  if (DETERMINERS.has(lower)) return "Determiner";
  if (PREPOSITIONS.has(lower)) return "Preposition";
  if (CONJUNCTIONS.has(lower)) return "Conjunction";
  if (PRONOUNS.has(lower)) return "Pronoun";
  if (COMMON_VERBS.has(lower)) return "Verb";
  if (/(?:tion|ment|ness|ity|ship|workbench|runtime|transport)$/.test(lower)) return "Noun";
  if (/(?:ous|ive|able|ible|al|ic|ful|less|quick|local)$/.test(lower)) return "Adjective";
  if (/(?:ing|ed|ize|ise)$/.test(lower)) return "Verb";
  return "Noun";
}

function extractHeuristicEntities(text, rawTokens) {
  const entities = [];
  const sentenceStarts = new Set([0]);
  const sentenceBreakRe = /[.!?\n]+\s*/g;
  let m;
  while ((m = sentenceBreakRe.exec(text)) !== null) {
    sentenceStarts.add(m.index + m[0].length);
  }

  let i = 0;
  while (i < rawTokens.length && entities.length < 64) {
    const tok = rawTokens[i];
    const isCapitalized = /^[A-Z][\p{L}\p{N}-]*$/u.test(tok.text);
    const isAcronym = /^[A-Z]{2,}[0-9]*$/.test(tok.text);
    const atSentenceStart = sentenceStarts.has(tok.start);

    if (isCapitalized || isAcronym) {
      let endIdx = i;
      while (
        endIdx + 1 < rawTokens.length &&
        /^[ \t]+$/.test(text.slice(rawTokens[endIdx].end, rawTokens[endIdx + 1].start)) &&
        /^[A-Z][\p{L}\p{N}-]*$/u.test(rawTokens[endIdx + 1].text)
      ) {
        endIdx += 1;
      }

      const spanWords = rawTokens.slice(i, endIdx + 1);
      const spanText = text.slice(spanWords[0].start, spanWords[spanWords.length - 1].end);
      const lastLower = spanWords[spanWords.length - 1].text.toLowerCase();
      const prevWord = i > 0 ? rawTokens[i - 1].text.toLowerCase() : "";

      if (spanWords.length > 1 || !atSentenceStart || isAcronym || ORG_SUFFIXES.has(lastLower)) {
        let type = "PersonalName";
        if (ORG_SUFFIXES.has(lastLower) || isAcronym) {
          type = "OrganizationName";
        } else if (PLACE_PRECEDERS.has(prevWord)) {
          type = "PlaceName";
        } else if (spanWords.length === 1) {
          type = "OrganizationName";
        }
        entities.push({
          text: spanText,
          type,
          start: spanWords[0].start,
          end: spanWords[spanWords.length - 1].end,
        });
      }
      i = endIdx + 1;
      continue;
    }
    i += 1;
  }

  return entities;
}

export function analyzeTextFallback(text, { platform = process.platform, task = "analyze", targetLocale = "" } = {}) {
  const str = String(text ?? "");
  const byteLength = Buffer.byteLength(str, "utf8");

  const rawTokens = [];
  const wordRe = /[\p{L}\p{N}]+(?:['-][\p{L}\p{N}]+)*/gu;
  let match;
  let totalWordChars = 0;
  while ((match = wordRe.exec(str)) !== null) {
    const word = match[0];
    totalWordChars += word.length;
    rawTokens.push({
      text: word,
      start: match.index,
      end: match.index + word.length,
    });
  }

  const lowerWords = rawTokens.map((t) => t.text.toLowerCase());
  const { language, confidence } = detectLanguageHeuristic(str, lowerWords);

  const sentenceSegments = str
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const sentenceCount = sentenceSegments.length;

  const lexicalClassCounts = {};
  const tokens = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const item = rawTokens[i];
    const lexicalClass = classifyLexicalToken(item.text);
    lexicalClassCounts[lexicalClass] = (lexicalClassCounts[lexicalClass] || 0) + 1;
    if (tokens.length < 128) {
      tokens.push({
        text: item.text,
        lexicalClass,
        start: item.start,
        end: item.end,
      });
    }
  }

  const entities = extractHeuristicEntities(str, rawTokens);
  const wordCount = rawTokens.length;
  const averageWordLength = wordCount > 0 ? Math.round((totalWordChars / wordCount) * 100) / 100 : 0;

  const summaryMetrics = {
    averageWordLength,
    byteLength,
    characterCount: str.length,
    entityCount: entities.length,
    lexicalClassCounts,
    sentenceCount,
    task,
    wordCount,
  };
  if (targetLocale) {
    summaryMetrics.targetLocale = targetLocale;
  }

  return {
    available: true,
    platform: String(platform),
    source: "js-deterministic-fallback",
    language,
    confidence,
    tokenCount: wordCount,
    sentenceCount,
    tokens,
    entities,
    summaryMetrics,
    measuredAt: Date.now(),
  };
}

export function parseVisionHelperJson(stdout) {
  const raw = String(stdout ?? "").trim();
  if (!raw) return { ok: false };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false };
    }
    if (parsed.error === "InputTooLarge") {
      return { ok: false, error: "InputTooLarge", maxBytes: Number(parsed.maxBytes) || MAX_INPUT_BYTES };
    }
    if (parsed.available !== true) {
      return { ok: false };
    }
    return {
      ok: true,
      data: {
        available: true,
        platform: typeof parsed.platform === "string" ? parsed.platform : "darwin",
        source: "macos-vision-helper",
        language: typeof parsed.language === "string" ? parsed.language : "und",
        confidence: Number.isFinite(Number(parsed.confidence)) ? Number(parsed.confidence) : 0,
        tokenCount: Number.isFinite(Number(parsed.tokenCount)) ? Number(parsed.tokenCount) : 0,
        sentenceCount: Number.isFinite(Number(parsed.sentenceCount)) ? Number(parsed.sentenceCount) : 0,
        tokens: Array.isArray(parsed.tokens) ? parsed.tokens : [],
        entities: Array.isArray(parsed.entities) ? parsed.entities : [],
        summaryMetrics:
          parsed.summaryMetrics && typeof parsed.summaryMetrics === "object" ? parsed.summaryMetrics : {},
        measuredAt: Date.now(),
      },
    };
  } catch {
    return { ok: false };
  }
}

function execHelperWithStdin(binPath, stdinPayload, { timeoutMs = 3000, maxBuffer = 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      binPath,
      [],
      { timeout: timeoutMs, maxBuffer, encoding: "utf8" },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
    if (child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE when helper exits before reading full stdin.
      });
      child.stdin.end(stdinPayload, "utf8");
    }
  });
}

function preserveTokenCase(sourceWord, targetWord) {
  if (!sourceWord) return targetWord;
  if (sourceWord === sourceWord.toUpperCase() && sourceWord.length > 1) {
    return targetWord.toUpperCase();
  }
  if (sourceWord[0] === sourceWord[0].toUpperCase() && sourceWord[0] !== sourceWord[0].toLowerCase()) {
    return targetWord[0].toUpperCase() + targetWord.slice(1);
  }
  return targetWord;
}

export function createOsLocalAiVisionTransport({
  execImpl,
  platform = process.platform,
  helperBinPath,
  existsSyncImpl,
  timeoutMs = 3000,
} = {}) {
  const hasCustomExec = typeof execImpl === "function";
  const resolvedBinPath = helperBinPath || DEFAULT_HELPER_BIN;
  const checkExists = typeof existsSyncImpl === "function" ? existsSyncImpl : fs.existsSync;

  const statusListeners = new Set();
  let activeOperations = 0;
  let lastOperation = null;

  function isNativeHelperAvailable() {
    if (platform !== "darwin") return false;
    if (hasCustomExec) {
      return typeof existsSyncImpl === "function" ? Boolean(existsSyncImpl(resolvedBinPath)) : true;
    }
    try {
      return Boolean(checkExists(resolvedBinPath));
    } catch {
      return false;
    }
  }

  function buildStatusSnapshot(phase = "idle", detail = null) {
    const nativeHelperAvailable = isNativeHelperAvailable();
    return {
      event: "status",
      phase,
      ready: true,
      platform: String(platform),
      nativeHelperAvailable,
      backend: nativeHelperAvailable ? "darwin-natural-language" : "js-deterministic-fallback",
      maxInputBytes: MAX_INPUT_BYTES,
      activeOperations,
      lastOperation,
      detail,
      measuredAt: Date.now(),
    };
  }

  function emitStatus(phase, detail = null) {
    if (statusListeners.size === 0) return;
    const snapshot = buildStatusSnapshot(phase, detail);
    for (const listener of [...statusListeners]) {
      try {
        listener(snapshot);
      } catch {
        // Isolate listener errors from transport execution.
      }
    }
  }

  async function runAnalyzeText({ text = "", task = "analyze", targetLocale = "" } = {}) {
    const { text: cleanText } = assertInputWithinLimit(text, "text");

    if (isNativeHelperAvailable()) {
      const jsonPayload = JSON.stringify({ task, text: cleanText, targetLocale });
      const stdinPayload =
        Buffer.byteLength(jsonPayload, "utf8") <= MAX_INPUT_BYTES ? jsonPayload : cleanText;
      try {
        const res = hasCustomExec
          ? await execImpl(resolvedBinPath, [], { timeout: timeoutMs, input: stdinPayload })
          : await execHelperWithStdin(resolvedBinPath, stdinPayload, { timeoutMs });
        const parsed = parseVisionHelperJson(res?.stdout);
        if (parsed.ok) {
          return parsed.data;
        }
      } catch (err) {
        const parsedErr = parseVisionHelperJson(err?.stdout);
        if (parsedErr.error === "InputTooLarge") {
          const capErr = new Error(`InputTooLarge: exceeded ${MAX_INPUT_BYTES}-byte limit`);
          capErr.code = "InputTooLarge";
          capErr.maxBytes = MAX_INPUT_BYTES;
          throw capErr;
        }
        // Fall through to deterministic JS fallback when native helper fails or times out.
      }
    }

    return analyzeTextFallback(cleanText, { platform, task, targetLocale });
  }

  async function getCapabilities() {
    const nativeHelperAvailable = isNativeHelperAvailable();
    return {
      available: true,
      platform: String(platform),
      nativeHelperAvailable,
      nativeHelperPath: nativeHelperAvailable ? resolvedBinPath : null,
      frameworks: platform === "darwin" ? ["NaturalLanguage", "Foundation"] : [],
      backend: nativeHelperAvailable ? "darwin-natural-language" : "js-deterministic-fallback",
      maxInputBytes: MAX_INPUT_BYTES,
      methods: ["getCapabilities", "analyzeText", "ocrSample", "translatePreview"],
      supportedOcrSamples: Object.keys(OCR_FIXTURES),
      supportedTargetLocales: Object.keys(TRANSLATION_LEXICONS),
      measuredAt: Date.now(),
    };
  }

  async function ocrSample(args = {}) {
    const sampleId = typeof args?.sampleId === "string" && args.sampleId.trim() ? args.sampleId.trim() : "spec-card";
    const hasInlineText = typeof args?.text === "string";

    let lines;
    let label;
    let mode;

    if (hasInlineText) {
      const { text: cleanText } = assertInputWithinLimit(args.text, "text");
      lines = cleanText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      label = typeof args?.label === "string" && args.label.trim() ? args.label.trim() : "Inline OCR Sample";
      mode = "inline-text-fixture";
    } else {
      const fixture = OCR_FIXTURES[sampleId];
      if (!fixture) {
        const err = new Error(
          `InvalidOcrSample: unknown sampleId '${sampleId}'. Allowed: ${Object.keys(OCR_FIXTURES).join(", ")}`,
        );
        err.code = "InvalidOcrSample";
        throw err;
      }
      lines = [...fixture.lines];
      label = fixture.label;
      mode = "fixture-ocr";
    }

    const combinedText = lines.join("\n");
    const analysis = await runAnalyzeText({ text: combinedText, task: "ocr-analysis" });
    const blocks = lines.map((line, index) => ({
      index,
      text: line,
      confidence: Math.round((0.98 - Math.min(0.08, index * 0.01)) * 1000) / 1000,
      boundingBox: {
        x: 24,
        y: 20 + index * 32,
        width: Math.min(920, Math.max(80, line.length * 10)),
        height: 24,
      },
    }));

    return {
      available: true,
      platform: String(platform),
      sampleId: hasInlineText ? "inline" : sampleId,
      label,
      mode,
      text: combinedText,
      blocks,
      lineCount: blocks.length,
      language: analysis.language,
      tokenCount: analysis.tokenCount,
      confidence: blocks.length > 0 ? blocks[0].confidence : 0,
      source: analysis.source,
      measuredAt: Date.now(),
    };
  }

  async function translatePreview(args = {}) {
    const { text: cleanText } = assertInputWithinLimit(args?.text ?? "", "text");
    const requestedTarget =
      typeof args?.targetLocale === "string" && args.targetLocale.trim()
        ? args.targetLocale.trim().toLowerCase().split(/[-_]/)[0]
        : "es";

    const analysis = await runAnalyzeText({
      text: cleanText,
      task: "translate-preview",
      targetLocale: requestedTarget,
    });

    const sourceLocale =
      typeof args?.sourceLocale === "string" && args.sourceLocale.trim()
        ? args.sourceLocale.trim().toLowerCase().split(/[-_]/)[0]
        : analysis.language;

    const lexicon = TRANSLATION_LEXICONS[requestedTarget] || null;
    let matchedTerms = 0;

    let translatedText;
    if (!cleanText) {
      translatedText = "";
    } else if (sourceLocale === requestedTarget) {
      translatedText = cleanText;
    } else if (lexicon) {
      translatedText = cleanText.replace(/[\p{L}]+/gu, (word) => {
        const replacement = lexicon[word.toLowerCase()];
        if (replacement) {
          matchedTerms += 1;
          return preserveTokenCase(word, replacement);
        }
        return word;
      });
    } else {
      translatedText = `[${requestedTarget} preview] ${cleanText}`;
    }

    return {
      available: true,
      platform: String(platform),
      sourceLocale,
      targetLocale: requestedTarget,
      sourceText: cleanText,
      translatedText,
      mode: "local-preview",
      offline: true,
      matchedTerms,
      tokenCount: analysis.tokenCount,
      source: analysis.source,
      measuredAt: Date.now(),
    };
  }

  return {
    name: "os-local-ai-vision",
    schemaVersion: 1,
    description:
      "Local text analysis, deterministic OCR fixture extraction, and offline translation preview backed by macOS NaturalLanguage when available, capped at 8192 UTF-8 bytes.",
    schemaText: [
      'call("os-local-ai-vision", "getCapabilities", {}) -> Promise<{ available, platform, nativeHelperAvailable, backend, maxInputBytes: 8192, methods, supportedOcrSamples, supportedTargetLocales, measuredAt }>',
      'call("os-local-ai-vision", "analyzeText", { text: string, task?: string }) -> Promise<{ available, platform, source, language, confidence, tokenCount, sentenceCount, tokens, entities, summaryMetrics, measuredAt }>',
      'call("os-local-ai-vision", "ocrSample", { sampleId?: string, text?: string, label?: string }) -> Promise<{ available, platform, sampleId, label, mode, text, blocks, lineCount, language, tokenCount, confidence, source, measuredAt }>',
      'call("os-local-ai-vision", "translatePreview", { text: string, sourceLocale?: string, targetLocale?: string }) -> Promise<{ available, platform, sourceLocale, targetLocale, sourceText, translatedText, mode, offline, matchedTerms, tokenCount, source, measuredAt }>',
      'subscribe("os-local-ai-vision", "status", handler) -> () => void',
    ].join("\n"),

    async call(method, args = {}) {
      activeOperations += 1;
      lastOperation = method;
      emitStatus("running", { method });
      try {
        switch (method) {
          case "getCapabilities":
            return await getCapabilities();
          case "analyzeText":
            return await runAnalyzeText(args);
          case "ocrSample":
            return await ocrSample(args);
          case "translatePreview":
            return await translatePreview(args);
          default: {
            const err = new Error(`Unsupported os-local-ai-vision method: ${method}`);
            err.code = "UnsupportedMethod";
            throw err;
          }
        }
      } finally {
        activeOperations = Math.max(0, activeOperations - 1);
        emitStatus("idle", { method });
      }
    },

    subscribe(method, paramsOrHandler, emitArg, signalArg) {
      if (method !== "status") {
        throw new Error(`Unsupported os-local-ai-vision subscription: ${method}`);
      }
      let handler = emitArg;
      let signal = signalArg;
      if (typeof paramsOrHandler === "function") {
        handler = paramsOrHandler;
        signal = emitArg;
      }
      if (typeof handler !== "function") {
        throw new Error("os-local-ai-vision subscribe('status', handler) requires a callback function");
      }
      if (signal?.aborted) {
        return () => {};
      }

      statusListeners.add(handler);
      try {
        handler(buildStatusSnapshot("subscribed"));
      } catch {
        // Isolate initial emit listener errors.
      }

      const stop = () => {
        statusListeners.delete(handler);
        signal?.removeEventListener("abort", stop);
      };
      signal?.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
}

export const osLocalAiVisionTransport = createOsLocalAiVisionTransport();
export default osLocalAiVisionTransport;
