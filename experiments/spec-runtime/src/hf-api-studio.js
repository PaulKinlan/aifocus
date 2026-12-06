import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseWebIdlContract } from "./idl-studio.js";
import { resolveProvider, streamModelText } from "./llm-bridge.js";
import { sha256Hex } from "./spec-parser.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = path.resolve(THIS_DIR, "..");

export const HF_MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
export const TRANSFORMERS_JS_CDN_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5";

function deepFreeze(value) {
  if (!value || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function makeCodedError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

export const CURATED_HF_MODELS = deepFreeze([
  {
    slug: "qwen-tiny-llm",
    name: "Qwen2.5 0.5B Instruct",
    hfId: "onnx-community/Qwen2.5-0.5B-Instruct",
    task: "text-generation",
    modality: "text",
    backend: "webgpu",
    dtype: "q4f16",
    sizeMB: 500,
    runtime: "transformers.js",
    blurb: "Compact instruction-following text generation model for client-side WebGPU or WASM execution.",
    suggestedMount: "navigator.ai.languageModel",
  },
  {
    slug: "whisper-speech-to-text",
    name: "Whisper Base Timestamped",
    hfId: "onnx-community/whisper-base_timestamped",
    task: "automatic-speech-recognition",
    modality: "audio",
    backend: "webgpu",
    dtype: "q8",
    sizeMB: 120,
    runtime: "transformers.js",
    blurb: "Automatic speech recognition emitting transcripts and word-level timestamps.",
    suggestedMount: "navigator.ai.speechRecognizer",
  },
  {
    slug: "kokoro-text-to-speech",
    name: "Kokoro 82M v1.0 ONNX",
    hfId: "onnx-community/Kokoro-82M-v1.0-ONNX",
    task: "text-to-speech",
    modality: "audio",
    backend: "webgpu",
    dtype: "q8",
    sizeMB: 90,
    runtime: "transformers.js",
    blurb: "Neural speech synthesis generating PCM audio waveforms locally in browser WebGPU/WASM.",
    suggestedMount: "navigator.ai.speechSynthesizer",
  },
  {
    slug: "minilm-embeddings",
    name: "all-MiniLM-L6 v2",
    hfId: "Xenova/all-MiniLM-L6-v2",
    task: "feature-extraction",
    modality: "embeddings",
    backend: "wasm",
    dtype: "q8",
    sizeMB: 25,
    runtime: "transformers.js",
    blurb: "Dense 384-dimensional sentence embeddings for client-side similarity and retrieval.",
    suggestedMount: "navigator.ai.embedder",
  },
  {
    slug: "detr-object-detection",
    name: "DETR ResNet-50",
    hfId: "Xenova/detr-resnet-50",
    task: "object-detection",
    modality: "vision",
    backend: "wasm",
    dtype: "q8",
    sizeMB: 160,
    runtime: "transformers.js",
    blurb: "End-to-end transformer object detector outputting labeled bounding boxes and confidence scores.",
    suggestedMount: "navigator.ai.objectDetector",
  },
  {
    slug: "sentiment-classifier",
    name: "DistilBERT SST-2",
    hfId: "Xenova/distilbert-base-uncased-finetuned-sst-2-english",
    task: "text-classification",
    modality: "text",
    backend: "wasm",
    dtype: "q8",
    sizeMB: 65,
    runtime: "transformers.js",
    blurb: "Sequence classifier producing normalized positive and negative label scores for text.",
    suggestedMount: "navigator.ai.textClassifier",
  },
  {
    slug: "m2m100-translation",
    name: "M2M100 418M",
    hfId: "Xenova/m2m100_418M",
    task: "translation",
    modality: "text",
    backend: "wasm",
    dtype: "q8",
    sizeMB: 470,
    runtime: "transformers.js",
    blurb: "Direct multilingual translation model across 100 languages without an English pivot.",
    suggestedMount: "navigator.ai.translator",
  },
  {
    slug: "smolvlm-vision-language",
    name: "SmolVLM 256M Instruct",
    hfId: "HuggingFaceTB/SmolVLM-256M-Instruct",
    task: "image-text-to-text",
    modality: "vision-language",
    backend: "webgpu",
    dtype: "q4f16",
    sizeMB: 250,
    runtime: "transformers.js",
    blurb: "Compact multimodal vision-language model answering prompts over image inputs.",
    suggestedMount: "navigator.ai.visionLanguage",
  },
  {
    slug: "clip-zero-shot-image",
    name: "CLIP ViT-Base Patch16",
    hfId: "Xenova/clip-vit-base-patch16",
    task: "zero-shot-image-classification",
    modality: "vision",
    backend: "wasm",
    dtype: "q8",
    sizeMB: 90,
    runtime: "transformers.js",
    blurb: "Zero-shot image classifier scoring images against arbitrary caller-provided label arrays.",
    suggestedMount: "navigator.ai.zeroShotVision",
  },
  {
    slug: "depth-anything",
    name: "Depth Anything v2 Small",
    hfId: "onnx-community/depth-anything-v2-small",
    task: "depth-estimation",
    modality: "vision",
    backend: "webgpu",
    dtype: "fp16",
    sizeMB: 100,
    runtime: "transformers.js",
    blurb: "Monocular depth estimation predicting per-pixel relative depth statistics for an image.",
    suggestedMount: "navigator.ai.depthEstimator",
  },
]);

const TASK_TO_MOUNT = Object.freeze({
  "text-generation": { mount: "navigator.ai.languageModel", iface: "AILanguageModelFactory", method: "prompt" },
  "automatic-speech-recognition": { mount: "navigator.ai.speechRecognizer", iface: "AISpeechRecognizerFactory", method: "transcribe" },
  "text-to-speech": { mount: "navigator.ai.speechSynthesizer", iface: "AISpeechSynthesizerFactory", method: "synthesize" },
  "feature-extraction": { mount: "navigator.ai.embedder", iface: "AIEmbedderFactory", method: "embed" },
  "sentence-similarity": { mount: "navigator.ai.embedder", iface: "AIEmbedderFactory", method: "embed" },
  "object-detection": { mount: "navigator.ai.objectDetector", iface: "AIObjectDetectorFactory", method: "detect" },
  "text-classification": { mount: "navigator.ai.textClassifier", iface: "AITextClassifierFactory", method: "classify" },
  "zero-shot-classification": { mount: "navigator.ai.textClassifier", iface: "AITextClassifierFactory", method: "classify" },
  translation: { mount: "navigator.ai.translator", iface: "AITranslatorFactory", method: "translate" },
  "image-text-to-text": { mount: "navigator.ai.visionLanguage", iface: "AIVisionLanguageFactory", method: "describe" },
  "image-to-text": { mount: "navigator.ai.visionLanguage", iface: "AIVisionLanguageFactory", method: "describe" },
  "zero-shot-image-classification": { mount: "navigator.ai.zeroShotVision", iface: "AIZeroShotVisionFactory", method: "classifyImage" },
  "image-classification": { mount: "navigator.ai.zeroShotVision", iface: "AIZeroShotVisionFactory", method: "classifyImage" },
  "depth-estimation": { mount: "navigator.ai.depthEstimator", iface: "AIDepthEstimatorFactory", method: "estimateDepth" },
});

let cachedCatalog = { path: null, mtimeMs: 0, entries: null };

function defaultWebAiCatalogPath() {
  const envPath = String(process.env.WEBAI_MODELS_JSON || "").trim();
  if (envPath) return envPath;
  return path.resolve(PKG_ROOT, "..", "..", "..", "web-ai-showcase", "models.json");
}

function loadWebAiCatalogIndex(catalogPath = defaultWebAiCatalogPath()) {
  if (!catalogPath) return { available: false, total: 0, entries: [] };
  try {
    const stat = fs.statSync(catalogPath);
    if (cachedCatalog.entries && cachedCatalog.path === catalogPath && cachedCatalog.mtimeMs === stat.mtimeMs) {
      return { available: true, total: cachedCatalog.entries.length, entries: cachedCatalog.entries };
    }
    const raw = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
    const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.models) ? raw.models : Object.values(raw || {});
    const compact = [];
    for (const row of rows) {
      const hfId = String(row?.hfId || "").trim();
      if (!hfId || !HF_MODEL_ID_RE.test(hfId)) continue;
      compact.push({
        slug: String(row.slug || "").trim(),
        name: String(row.name || hfId).trim(),
        hfId,
        task: String(row.task || "text-generation").trim(),
        modality: String(row.modality || "").trim(),
        backend: String(row.backend || "wasm").trim(),
        dtype: String(row.dtype || "q8").trim(),
        sizeMB: Number.isFinite(Number(row.sizeMB)) ? Number(row.sizeMB) : null,
        runtime: String(row.runtime || "transformers.js").trim(),
        status: String(row.status || "").trim(),
        blurb: String(row.blurb || "").trim().slice(0, 240),
      });
    }
    cachedCatalog = { path: catalogPath, mtimeMs: stat.mtimeMs, entries: compact };
    return { available: true, total: compact.length, entries: compact };
  } catch {
    return { available: false, total: 0, entries: [] };
  }
}

export function normalizeHfModelId(raw) {
  if (typeof raw !== "string") {
    throw makeCodedError(TypeError, "InvalidHfModelId", "Model identifier must be a string such as 'Xenova/all-MiniLM-L6-v2'");
  }
  let candidate = raw.trim();
  if (!candidate) {
    throw makeCodedError(TypeError, "InvalidHfModelId", "Model identifier must not be empty");
  }
  if (/^https?:\/\//i.test(candidate)) {
    let url;
    try {
      url = new URL(candidate);
    } catch {
      throw makeCodedError(TypeError, "InvalidHfModelId", `Invalid Hugging Face URL '${raw}'`);
    }
    if (url.hostname !== "huggingface.co" && url.hostname !== "www.huggingface.co") {
      throw makeCodedError(TypeError, "InvalidHfModelId", "URL must point to huggingface.co");
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length < 2) {
      throw makeCodedError(TypeError, "InvalidHfModelId", "Hugging Face URL must include owner/model");
    }
    candidate = `${parts[0]}/${parts[1]}`;
  }
  if (candidate.includes("..") || candidate.includes("\\") || candidate.includes("?") || candidate.includes("#")) {
    throw makeCodedError(TypeError, "InvalidHfModelId", `Model identifier '${raw}' contains disallowed characters`);
  }
  if (!HF_MODEL_ID_RE.test(candidate)) {
    throw makeCodedError(
      TypeError,
      "InvalidHfModelId",
      `Expected 'owner/model' (matching ${HF_MODEL_ID_RE}), got '${raw}'`,
    );
  }
  return candidate;
}

export function inferTaskFromModelIdOrTags(hfId, tags = []) {
  const text = `${hfId} ${(Array.isArray(tags) ? tags : []).join(" ")}`.toLowerCase();
  if (/whisper|wav2vec|parakeet|asr|speech-recognition/.test(text)) return "automatic-speech-recognition";
  if (/kokoro|bark|mms-tts|speecht5|tts|text-to-speech/.test(text)) return "text-to-speech";
  if (/minilm|bge|e5-|gte-|embed|sentence-similarity|feature-extraction/.test(text)) return "feature-extraction";
  if (/smolvlm|qwen.*vl|florence|llava|moondream|image-text-to-text|vlm/.test(text)) return "image-text-to-text";
  if (/depth-anything|depth-estimation|dpt-/.test(text)) return "depth-estimation";
  if (/clip|siglip|zero-shot-image/.test(text)) return "zero-shot-image-classification";
  if (/detr|yolo|rt-detr|owlvit|object-detection/.test(text)) return "object-detection";
  if (/m2m100|nllb|opus-mt|translation/.test(text)) return "translation";
  if (/sst-2|sentiment|roberta.*emotion|text-classification/.test(text)) return "text-classification";
  return "text-generation";
}

export function searchHfCatalog({
  query = "",
  task = "",
  limit = 24,
  catalogPath = defaultWebAiCatalogPath(),
} = {}) {
  const cleanQuery = String(query || "").trim().toLowerCase();
  const cleanTask = String(task || "").trim().toLowerCase();
  const cap = Math.max(1, Math.min(100, Number(limit) || 24));

  const catalog = loadWebAiCatalogIndex(catalogPath);
  const curatedMap = new Map(CURATED_HF_MODELS.map((m) => [m.hfId, m]));
  const combined = [...CURATED_HF_MODELS];

  if (catalog.available) {
    for (const entry of catalog.entries) {
      if (!curatedMap.has(entry.hfId)) {
        combined.push(entry);
      }
    }
  }

  const results = [];
  for (const item of combined) {
    if (cleanTask && String(item.task || "").toLowerCase() !== cleanTask) continue;
    if (cleanQuery) {
      const hay = `${item.hfId} ${item.name} ${item.task} ${item.blurb} ${item.slug}`.toLowerCase();
      if (!hay.includes(cleanQuery)) continue;
    }
    results.push({
      ...item,
      curated: curatedMap.has(item.hfId),
      suggestedMount: TASK_TO_MOUNT[item.task]?.mount || "navigator.ai.model",
    });
    if (results.length >= cap) break;
  }

  return {
    curated: CURATED_HF_MODELS,
    catalogAvailable: catalog.available,
    catalogTotal: catalog.total,
    results,
  };
}

export async function inspectHfModel(
  rawModelId,
  {
    fetchImpl = globalThis.fetch,
    offline = false,
    timeoutMs = 5000,
    catalogPath = defaultWebAiCatalogPath(),
  } = {},
) {
  const hfId = normalizeHfModelId(rawModelId);
  const curated = CURATED_HF_MODELS.find((m) => m.hfId.toLowerCase() === hfId.toLowerCase()) || null;
  const catalog = loadWebAiCatalogIndex(catalogPath);
  const catalogHit = catalog.available
    ? catalog.entries.find((m) => m.hfId.toLowerCase() === hfId.toLowerCase()) || null
    : null;

  let hubData = null;
  let hubFetched = false;
  let hubError = null;

  if (!offline && typeof fetchImpl === "function") {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), Math.max(500, timeoutMs)) : null;
    try {
      const url = `https://huggingface.co/api/models/${hfId}`;
      const res = await fetchImpl(url, {
        headers: { accept: "application/json" },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (res?.ok) {
        hubData = await res.json();
        hubFetched = true;
      } else if (res) {
        hubError = `HTTP ${res.status}`;
      }
    } catch (err) {
      hubError = String(err?.message || err);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const tags = Array.isArray(hubData?.tags) ? hubData.tags : [];
  const siblings = Array.isArray(hubData?.siblings) ? hubData.siblings : [];
  const onnxReady =
    Boolean(curated || catalogHit) ||
    siblings.some((s) => /\.onnx$/i.test(String(s?.rfilename || ""))) ||
    tags.some((t) => /^(onnx|transformers\.js)$/i.test(String(t)));

  const task =
    String(hubData?.pipeline_tag || "").trim() ||
    curated?.task ||
    catalogHit?.task ||
    inferTaskFromModelIdOrTags(hfId, tags);

  const backend =
    curated?.backend ||
    catalogHit?.backend ||
    (task === "text-generation" || task === "automatic-speech-recognition" || task === "image-text-to-text" || task === "text-to-speech" || task === "depth-estimation"
      ? "webgpu"
      : "wasm");

  const dtype = curated?.dtype || catalogHit?.dtype || (backend === "webgpu" ? "q4f16" : "q8");
  const name = curated?.name || catalogHit?.name || hfId.split("/")[1] || hfId;
  const blurb =
    curated?.blurb ||
    catalogHit?.blurb ||
    `Hugging Face '${task}' model (${hfId}) adapted to a WebIDL capability interface.`;

  return {
    hfId,
    slug: (curated?.slug || catalogHit?.slug || hfId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")).slice(0, 60),
    name,
    task,
    modality: curated?.modality || catalogHit?.modality || "ai",
    backend,
    dtype,
    sizeMB: curated?.sizeMB ?? catalogHit?.sizeMB ?? null,
    runtime: curated?.runtime || catalogHit?.runtime || "transformers.js",
    blurb,
    onnxReady,
    libraryName: hubData?.library_name || (onnxReady ? "transformers.js" : "transformers"),
    downloads: typeof hubData?.downloads === "number" ? hubData.downloads : null,
    likes: typeof hubData?.likes === "number" ? hubData.likes : null,
    gated: Boolean(hubData?.gated),
    hubFetched,
    hubError,
    sourceCatalog: curated ? "curated" : catalogHit ? "webai.show" : hubFetched ? "huggingface-hub" : "inferred",
    suggestedMount: TASK_TO_MOUNT[task]?.mount || "navigator.ai.model",
  };
}

function taskContractSpec(task) {
  switch (task) {
    case "automatic-speech-recognition":
      return {
        iface: "AISpeechRecognizerFactory",
        defaultMount: "navigator.ai.speechRecognizer",
        dictName: "ASRResult",
        dictFields: [
          "  DOMString text;",
          "  sequence<object> chunks;",
          "  DOMString modelId;",
          "  DOMString device;",
          "  DOMHighResTimeStamp durationMs;",
        ],
        methods: [
          '  Promise<object> transcribe(DOMString inputOrUrl, optional object options = {});',
        ],
        sampleMethod: "transcribe",
        sampleArgs: '"/audio/sample-command.wav", { timestamps: "word" }',
      };
    case "text-to-speech":
      return {
        iface: "AISpeechSynthesizerFactory",
        defaultMount: "navigator.ai.speechSynthesizer",
        dictName: "TTSSynthesisResult",
        dictFields: [
          "  DOMString voice;",
          "  unsigned long sampleRate;",
          "  unsigned long sampleCount;",
          "  double durationSeconds;",
          "  DOMString modelId;",
          "  DOMString device;",
        ],
        methods: [
          '  Promise<TTSSynthesisResult> synthesize(DOMString text, optional object options = {});',
        ],
        sampleMethod: "synthesize",
        sampleArgs: '"Web API prototype synthesis ready.", { voice: "af_heart" }',
      };
    case "feature-extraction":
    case "sentence-similarity":
      return {
        iface: "AIEmbedderFactory",
        defaultMount: "navigator.ai.embedder",
        dictName: "EmbeddingResult",
        dictFields: [
          "  sequence<double> vector;",
          "  unsigned long dimensions;",
          "  DOMString modelId;",
          "  DOMString device;",
          "  double latencyMs;",
        ],
        methods: [
          "  Promise<EmbeddingResult> embed(DOMString text, optional object options = {});",
          "  double cosineSimilarity(sequence<double> a, sequence<double> b);",
        ],
        sampleMethod: "embed",
        sampleArgs: '"WebIDL capability prototyping in Chrome"',
      };
    case "object-detection":
      return {
        iface: "AIObjectDetectorFactory",
        defaultMount: "navigator.ai.objectDetector",
        dictName: "ObjectDetectionResult",
        dictFields: [
          "  sequence<object> detections;",
          "  unsigned long count;",
          "  DOMString modelId;",
          "  DOMString device;",
          "  double latencyMs;",
        ],
        methods: [
          "  Promise<ObjectDetectionResult> detect(DOMString imageRef, optional object options = {});",
        ],
        sampleMethod: "detect",
        sampleArgs: '"sample://desk-scene", { threshold: 0.7 }',
      };
    case "text-classification":
    case "zero-shot-classification":
      return {
        iface: "AITextClassifierFactory",
        defaultMount: "navigator.ai.textClassifier",
        dictName: "TextClassificationResult",
        dictFields: [
          "  DOMString label;",
          "  double score;",
          "  sequence<object> scores;",
          "  DOMString modelId;",
          "  double latencyMs;",
        ],
        methods: [
          "  Promise<TextClassificationResult> classify(DOMString text, optional object options = {});",
        ],
        sampleMethod: "classify",
        sampleArgs: '"Local client-side WebGPU inference eliminates round-trip latency."',
      };
    case "translation":
      return {
        iface: "AITranslatorFactory",
        defaultMount: "navigator.ai.translator",
        dictName: "TranslationResult",
        dictFields: [
          "  DOMString translatedText;",
          "  DOMString sourceLanguage;",
          "  DOMString targetLanguage;",
          "  DOMString modelId;",
          "  double latencyMs;",
        ],
        methods: [
          "  Promise<TranslationResult> translate(DOMString text, optional object options = {});",
        ],
        sampleMethod: "translate",
        sampleArgs: '"Local inference in the browser", { srcLang: "en", tgtLang: "fr" }',
      };
    case "image-text-to-text":
    case "image-to-text":
      return {
        iface: "AIVisionLanguageFactory",
        defaultMount: "navigator.ai.visionLanguage",
        dictName: "VisionLanguageResult",
        dictFields: [
          "  DOMString text;",
          "  DOMString prompt;",
          "  DOMString modelId;",
          "  DOMString device;",
          "  double latencyMs;",
        ],
        methods: [
          "  Promise<VisionLanguageResult> describe(DOMString imageRef, optional DOMString question = \"Describe this image.\");",
        ],
        sampleMethod: "describe",
        sampleArgs: '"sample://ui-screenshot", "Summarize visible layout elements."',
      };
    case "zero-shot-image-classification":
    case "image-classification":
      return {
        iface: "AIZeroShotVisionFactory",
        defaultMount: "navigator.ai.zeroShotVision",
        dictName: "ImageClassificationResult",
        dictFields: [
          "  DOMString topLabel;",
          "  sequence<object> predictions;",
          "  DOMString modelId;",
          "  double latencyMs;",
        ],
        methods: [
          "  Promise<ImageClassificationResult> classifyImage(DOMString imageRef, sequence<DOMString> candidateLabels);",
        ],
        sampleMethod: "classifyImage",
        sampleArgs: '"sample://browser-ui", ["dashboard", "terminal", "diagram"]',
      };
    case "depth-estimation":
      return {
        iface: "AIDepthEstimatorFactory",
        defaultMount: "navigator.ai.depthEstimator",
        dictName: "DepthEstimationResult",
        dictFields: [
          "  unsigned long width;",
          "  unsigned long height;",
          "  double minDepth;",
          "  double maxDepth;",
          "  DOMString modelId;",
        ],
        methods: [
          "  Promise<DepthEstimationResult> estimateDepth(DOMString imageRef, optional object options = {});",
        ],
        sampleMethod: "estimateDepth",
        sampleArgs: '"sample://desk-scene"',
      };
    case "text-generation":
    default:
      return {
        iface: "AILanguageModelFactory",
        defaultMount: "navigator.ai.languageModel",
        dictName: "PromptResult",
        dictFields: [
          "  DOMString output;",
          "  unsigned long tokensGenerated;",
          "  double tokensPerSecond;",
          "  DOMString modelId;",
          "  DOMString device;",
        ],
        methods: [
          "  Promise<PromptResult> prompt(DOMString input, optional object options = {});",
        ],
        sampleMethod: "prompt",
        sampleArgs: '"List two benefits of WebGPU local inference."',
      };
  }
}

function buildHfWebIdl({ modelMeta, mount, runtimeMode, contractSpec }) {
  return [
    'enum AIAvailabilityState { "unavailable", "downloadable", "downloading", "available" };',
    'enum AIBackendMode { "webgpu", "wasm", "simulated" };',
    "",
    "dictionary AIModelOptions {",
    "  AIBackendMode device;",
    "  DOMString dtype;",
    "  AbortSignal signal;",
    "};",
    "",
    `dictionary ${contractSpec.dictName} {`,
    ...contractSpec.dictFields,
    "};",
    "",
    "[Exposed=Window]",
    `interface ${contractSpec.iface} : EventTarget {`,
    "  readonly attribute DOMString modelId;",
    "  readonly attribute DOMString task;",
    "  readonly attribute DOMString runtimeMode;",
    "  readonly attribute AIAvailabilityState status;",
    "  Promise<AIAvailabilityState> availability(optional AIModelOptions options = {});",
    "  Promise<object> capabilities();",
    "  Promise<object> create(optional AIModelOptions options = {});",
    ...contractSpec.methods,
    "};",
  ].join("\n");
}

function buildHfBrowserShim({ modelMeta, mount, runtimeMode, contractSpec, idl }) {
  const contract = parseWebIdlContract(idl, mount);
  const specHash = sha256Hex(JSON.stringify({ hfId: modelMeta.hfId, mount, runtimeMode, idl })).slice(0, 16);

  return `(() => {
  const HF_ID = ${JSON.stringify(modelMeta.hfId)};
  const TASK = ${JSON.stringify(modelMeta.task)};
  const RUNTIME_MODE = ${JSON.stringify(runtimeMode)};
  const PREFERRED_BACKEND = ${JSON.stringify(modelMeta.backend || "wasm")};
  const DEFAULT_DTYPE = ${JSON.stringify(modelMeta.dtype || "q8")};
  const TRANSFORMERS_URL = ${JSON.stringify(TRANSFORMERS_JS_CDN_URL)};
  const MOUNT_PATH = ${JSON.stringify(mount)};

  const et = new EventTarget();
  let currentStatus = RUNTIME_MODE === "simulated" ? "available" : "downloadable";
  let loadedPipelinePromise = null;
  let loadedDevice = RUNTIME_MODE === "simulated" ? "simulated" : PREFERRED_BACKEND;

  async function detectRealBackend(requested) {
    if (RUNTIME_MODE === "simulated") return "simulated";
    const pref = requested || PREFERRED_BACKEND;
    if (pref === "webgpu" && typeof navigator !== "undefined" && navigator.gpu?.requestAdapter) {
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter) return "webgpu";
      } catch {}
    }
    return "wasm";
  }

  function deterministicVector(text, dims = 16) {
    const s = String(text || "");
    const vec = new Array(dims).fill(0);
    for (let i = 0; i < s.length; i += 1) {
      const code = s.charCodeAt(i);
      vec[i % dims] += ((code % 31) - 15) / 15;
    }
    const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0)) || 1;
    return vec.map((v) => Number((v / norm).toFixed(4)));
  }

  function cosineSimilarity(a, b) {
    const va = Array.isArray(a) ? a : [];
    const vb = Array.isArray(b) ? b : [];
    const len = Math.min(va.length, vb.length);
    if (len === 0) return 0;
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < len; i += 1) {
      const x = Number(va[i]) || 0;
      const y = Number(vb[i]) || 0;
      dot += x * y;
      na += x * x;
      nb += y * y;
    }
    return na > 0 && nb > 0 ? Number((dot / (Math.sqrt(na) * Math.sqrt(nb))).toFixed(4)) : 0;
  }

  async function ensureTransformersPipeline(options = {}) {
    if (loadedPipelinePromise) return loadedPipelinePromise;
    currentStatus = "downloading";
    et.dispatchEvent(new CustomEvent("change", { detail: { status: currentStatus, hfId: HF_ID } }));
    loadedPipelinePromise = (async () => {
      const { pipeline, env } = await import(TRANSFORMERS_URL);
      env.allowLocalModels = false;
      loadedDevice = await detectRealBackend(options.device);
      const pipe = await pipeline(TASK, HF_ID, {
        device: loadedDevice,
        dtype: options.dtype || DEFAULT_DTYPE,
        progress_callback: (p) => {
          et.dispatchEvent(new CustomEvent("change", { detail: { status: p?.status || "progress", progress: p } }));
          if (typeof options.monitor === "function") options.monitor(p);
        },
      });
      currentStatus = "available";
      et.dispatchEvent(new CustomEvent("change", { detail: { status: currentStatus, hfId: HF_ID, device: loadedDevice } }));
      return pipe;
    })().catch((err) => {
      loadedPipelinePromise = null;
      currentStatus = "downloadable";
      throw err;
    });
    return loadedPipelinePromise;
  }

  function assertNotAborted(options) {
    if (options?.signal?.aborted) {
      const err = new Error("Inference aborted by AbortSignal");
      err.name = "AbortError";
      throw err;
    }
  }

  async function runInference(arg1, arg2, opts = {}) {
    assertNotAborted(opts);
    const t0 = typeof performance !== "undefined" && performance?.now ? performance.now() : Date.now();
    let activeDevice = loadedDevice;

    if (RUNTIME_MODE === "transformers-js") {
      try {
        const pipe = await ensureTransformersPipeline(opts);
        activeDevice = loadedDevice;
        const raw = TASK === "zero-shot-image-classification"
          ? await pipe(arg1, arg2)
          : TASK === "image-text-to-text"
            ? await pipe(arg1, arg2 || "Describe this image.")
            : await pipe(arg1, arg2 && typeof arg2 === "object" ? arg2 : undefined);
        const elapsed = Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0));
        return { raw, elapsed, activeDevice, simulated: false };
      } catch (err) {
        activeDevice = "simulated-fallback";
      }
    }

    const elapsed = Math.max(2, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0) + 4);
    if (TASK === "feature-extraction" || TASK === "sentence-similarity") {
      const vec = deterministicVector(arg1, 16);
      return {
        result: { vector: vec, dimensions: vec.length, modelId: HF_ID, device: activeDevice, latencyMs: elapsed, simulated: true },
        elapsed,
      };
    }
    if (TASK === "automatic-speech-recognition") {
      return {
        result: {
          text: "Browser Web API prototype transcribed cleanly from local weights.",
          chunks: [
            { text: "Browser", timestamp: [0.0, 0.42] },
            { text: "Web API", timestamp: [0.42, 0.91] },
            { text: "prototype", timestamp: [0.91, 1.45] },
          ],
          modelId: HF_ID,
          device: activeDevice,
          durationMs: elapsed,
          simulated: true,
        },
        elapsed,
      };
    }
    if (TASK === "text-to-speech") {
      const samples = new Float32Array(2400);
      return {
        result: {
          voice: arg2?.voice || "af_heart",
          sampleRate: 24000,
          sampleCount: samples.length,
          durationSeconds: 0.1,
          modelId: HF_ID,
          device: activeDevice,
          simulated: true,
        },
        elapsed,
      };
    }
    if (TASK === "object-detection") {
      return {
        result: {
          detections: [
            { label: "laptop", score: 0.94, box: { xmin: 42, ymin: 80, xmax: 320, ymax: 260 } },
            { label: "coffee cup", score: 0.86, box: { xmin: 340, ymin: 150, xmax: 410, ymax: 235 } },
          ],
          count: 2,
          modelId: HF_ID,
          device: activeDevice,
          latencyMs: elapsed,
          simulated: true,
        },
        elapsed,
      };
    }
    if (TASK === "text-classification" || TASK === "zero-shot-classification") {
      const lower = String(arg1 || "").toLowerCase();
      const neg = /\b(fail|error|bad|slow|broken)\b/.test(lower);
      const label = neg ? "NEGATIVE" : "POSITIVE";
      const score = neg ? 0.91 : 0.96;
      return {
        result: {
          label,
          score,
          scores: [
            { label, score },
            { label: neg ? "POSITIVE" : "NEGATIVE", score: Number((1 - score).toFixed(2)) },
          ],
          modelId: HF_ID,
          latencyMs: elapsed,
          simulated: true,
        },
        elapsed,
      };
    }
    if (TASK === "translation") {
      const tgt = arg2?.tgtLang || "fr";
      return {
        result: {
          translatedText: "[" + tgt + "] " + String(arg1 || ""),
          sourceLanguage: arg2?.srcLang || "en",
          targetLanguage: tgt,
          modelId: HF_ID,
          latencyMs: elapsed,
          simulated: true,
        },
        elapsed,
      };
    }
    if (TASK === "image-text-to-text" || TASK === "image-to-text") {
      return {
        result: {
          text: "Observed structured UI layout containing header controls, input bar, and tabular metrics.",
          prompt: String(arg2 || "Describe this image."),
          modelId: HF_ID,
          device: activeDevice,
          latencyMs: elapsed,
          simulated: true,
        },
        elapsed,
      };
    }
    if (TASK === "zero-shot-image-classification" || TASK === "image-classification") {
      const labels = Array.isArray(arg2) && arg2.length ? arg2 : ["diagram", "document", "interface"];
      return {
        result: {
          topLabel: String(labels[0]),
          predictions: labels.map((l, i) => ({ label: String(l), score: Number(Math.max(0.05, 0.85 - i * 0.25).toFixed(2)) })),
          modelId: HF_ID,
          latencyMs: elapsed,
          simulated: true,
        },
        elapsed,
      };
    }
    if (TASK === "depth-estimation") {
      return {
        result: {
          width: 518,
          height: 392,
          minDepth: 0.14,
          maxDepth: 12.8,
          modelId: HF_ID,
          latencyMs: elapsed,
          simulated: true,
        },
        elapsed,
      };
    }
    const textOut = "Client-side inference output for: " + String(arg1 || "").slice(0, 120);
    return {
      result: {
        output: textOut,
        tokensGenerated: Math.max(8, textOut.split(/\s+/).length),
        tokensPerSecond: 42.5,
        modelId: HF_ID,
        device: activeDevice,
        simulated: true,
      },
      elapsed,
    };
  }

  const primaryMethod = ${JSON.stringify(contractSpec.sampleMethod)};

  const api = {
    get modelId() { return HF_ID; },
    get task() { return TASK; },
    get runtimeMode() { return RUNTIME_MODE; },
    get status() { return currentStatus; },
    addEventListener(type, listener, opts) { et.addEventListener(type, listener, opts); },
    removeEventListener(type, listener, opts) { et.removeEventListener(type, listener, opts); },
    dispatchEvent(ev) { return et.dispatchEvent(ev); },
    async availability(options = {}) {
      assertNotAborted(options);
      if (RUNTIME_MODE === "simulated") return "available";
      return currentStatus;
    },
    async capabilities() {
      const dev = await detectRealBackend();
      return {
        modelId: HF_ID,
        task: TASK,
        runtimeMode: RUNTIME_MODE,
        preferredBackend: PREFERRED_BACKEND,
        activeDevice: dev,
        dtype: DEFAULT_DTYPE,
        specHash: ${JSON.stringify(specHash)},
      };
    },
    async create(options = {}) {
      assertNotAborted(options);
      if (RUNTIME_MODE === "transformers-js") {
        await ensureTransformersPipeline(options).catch(() => {});
      }
      let destroyed = false;
      const session = {
        get modelId() { return HF_ID; },
        get destroyed() { return destroyed; },
        async measureFootprint() {
          if (typeof performance !== "undefined" && typeof performance.measureUserAgentSpecificMemory === "function" && globalThis.crossOriginIsolated) {
            return await performance.measureUserAgentSpecificMemory();
          }
          return { bytes: ${Number(modelMeta.sizeMB || 100) * 1024 * 1024}, estimateOnly: true };
        },
        destroy() {
          destroyed = true;
          et.dispatchEvent(new CustomEvent("change", { detail: { destroyed: true, hfId: HF_ID } }));
        },
      };
      session[primaryMethod] = async (a, b) => {
        if (destroyed) throw new Error("Session has been destroyed");
        return await api[primaryMethod](a, b);
      };
      if (typeof api.cosineSimilarity === "function") {
        session.cosineSimilarity = api.cosineSimilarity;
      }
      return session;
    },
  };

  api[primaryMethod] = async (a, b) => {
    const out = await runInference(a, b, (b && typeof b === "object" && !Array.isArray(b)) ? b : {});
    if (out.raw !== undefined) {
      return { raw: out.raw, modelId: HF_ID, device: out.activeDevice, latencyMs: out.elapsed, simulated: out.simulated };
    }
    return out.result;
  };
  if (${JSON.stringify(contract.methods.some((m) => m.name === "cosineSimilarity"))}) {
    api.cosineSimilarity = cosineSimilarity;
  }

  const segments = MOUNT_PATH.split(".");
  let root = segments[0] === "window" ? globalThis : navigator;
  for (let i = 1; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (!root[seg] || typeof root[seg] !== "object") {
      Object.defineProperty(root, seg, { value: {}, configurable: true, enumerable: true, writable: true });
    }
    root = root[seg];
  }
  const leaf = segments[segments.length - 1];
  Object.defineProperty(root, leaf, { value: api, configurable: true, enumerable: true, writable: true });
})();`;
}

export async function designWebApiForHfModel({
  modelMeta,
  runtimeMode = "simulated",
  customGoal = "",
  mountOverride = "",
  llmOptions = {},
  env = process.env,
} = {}) {
  if (!modelMeta || typeof modelMeta !== "object" || !modelMeta.hfId) {
    throw makeCodedError(TypeError, "InvalidModelMeta", "designWebApiForHfModel requires inspected model metadata with hfId");
  }
  const cleanMode = runtimeMode === "transformers-js" ? "transformers-js" : "simulated";
  const contractSpec = taskContractSpec(modelMeta.task);
  const mount = String(mountOverride || "").trim() || modelMeta.suggestedMount || contractSpec.defaultMount;
  const slug = String(modelMeta.slug || modelMeta.hfId.split("/")[1] || "hf-model")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "hf-model-api";
  const title = `${modelMeta.name} (${modelMeta.task})`;

  let idl = buildHfWebIdl({ modelMeta, mount, runtimeMode: cleanMode, contractSpec });
  let notes = [
    `WebIDL capability interface backed by Hugging Face model '${modelMeta.hfId}' (task=${modelMeta.task}, preferredBackend=${modelMeta.backend}, dtype=${modelMeta.dtype}).`,
    cleanMode === "transformers-js"
      ? `Runtime mode 'transformers-js' loads @huggingface/transformers@3.7.5 (WebGPU when adapter available, WASM fallback).`
      : `Runtime mode 'simulated' runs deterministic client-side mock inference immediately with zero external model download.`,
    customGoal ? `Custom goal: ${String(customGoal).trim()}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  let sampleTest = [
    `const avail = await ${mount}.availability();`,
    `const caps = await ${mount}.capabilities();`,
    `const out = await ${mount}.${contractSpec.sampleMethod}(${contractSpec.sampleArgs});`,
    `console.log("Availability:", avail, caps);`,
    `console.log("Result:", out);`,
    "return out;",
  ].join("\n");

  const providerInfo = resolveProvider(env, llmOptions);
  if (customGoal && String(customGoal).trim() && providerInfo.provider !== "mock") {
    try {
      const { createModelInstance, stripCodeFences } = await import("./llm-bridge.js");
      const model = createModelInstance(providerInfo, env);
      const raw = await streamModelText({
        model,
        instructions: [
          "Return ONLY a JSON object with keys: idl, notes, sampleTest.",
          `Target mount: ${mount}`,
          `Keep standard lifecycle methods (availability, capabilities, create) and '${contractSpec.sampleMethod}'.`,
        ].join("\n"),
        messages: [
          {
            role: "user",
            content: `Refine WebIDL + sampleTest for Hugging Face model ${modelMeta.hfId} (${modelMeta.task}). Goal: ${customGoal}\n\nBase WebIDL:\n${idl}`,
          },
        ],
      });
      const parsed = JSON.parse(stripCodeFences(raw));
      if (parsed && typeof parsed.idl === "string" && parsed.idl.includes("interface ")) {
        idl = parsed.idl.trim();
        if (typeof parsed.notes === "string" && parsed.notes.trim()) notes = parsed.notes.trim();
        if (typeof parsed.sampleTest === "string" && parsed.sampleTest.trim()) sampleTest = parsed.sampleTest.trim();
      }
    } catch {
      // Fall back cleanly to deterministic WebIDL contract above
    }
  }

  const shimCode = buildHfBrowserShim({
    modelMeta,
    mount,
    runtimeMode: cleanMode,
    contractSpec,
    idl,
  });

  return {
    model: modelMeta,
    design: {
      slug,
      title,
      mount,
      transport: "pure-js",
      runtimeMode: cleanMode,
      hfId: modelMeta.hfId,
      task: modelMeta.task,
      idl,
      notes,
      sampleTest,
      shimCode,
    },
  };
}
