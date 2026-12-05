// Bluesky and ATProto management panel for /admin/.
// Builds all UI via DOM APIs only; never assembles HTML markup strings.

import { safeHref, safePostPath } from "./safe-href.js";

const MAX_GRAPHEMES = 300;
const MAX_THUMB_BYTES = 976_560;
const MAX_PDS_IMAGE_BYTES = 1_000_000;
const MAX_IMAGES = 4;
const MAX_ALT_GRAPHEMES = 2000;
const INITIAL_READY_LIMIT = 10;

const POST_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const PDS_MIMES = new Set(["image/jpeg", "image/png"]);
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

function graphemeLength(text) {
  let count = 0;
  for (const _ of segmenter.segment(String(text ?? ""))) count += 1;
  return count;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(props || {})) {
    if (val === undefined || val === null) continue;
    if (key.startsWith("on") && typeof val === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (key === "className") {
      node.className = val;
    } else if (key === "dataset" && typeof val === "object") {
      for (const [dk, dv] of Object.entries(val)) {
        if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
      }
    } else if (key in node) {
      node[key] = val;
    } else {
      node.setAttribute(key, String(val));
    }
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

function extLink(rawHref, label) {
  const safe = safeHref(rawHref);
  if (!safe) return el("span", {}, label || String(rawHref || ""));
  const a = el("a", { target: "_blank", rel: "noopener noreferrer" }, label || safe);
  a.href = safe;
  return a;
}

function internalLink(rawPath, label) {
  const safe = safePostPath(rawPath);
  if (!safe) return el("span", {}, label || String(rawPath || ""));
  const a = el("a", {}, label || safe);
  a.href = safe;
  return a;
}

function safeDataImage(raw) {
  if (typeof raw !== "string") return null;
  return /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(raw) ? raw : null;
}

function safeImagePreview(node, rawDataUrl, fallbackPath) {
  const cleanData = safeDataImage(rawDataUrl);
  if (cleanData) {
    node.src = cleanData;
    return true;
  }
  const cleanPath = safePostPath(fallbackPath);
  if (cleanPath) {
    node.src = cleanPath;
    return true;
  }
  return false;
}

function readImageDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("error", () => reject(new Error("Could not read selected image file")));
    reader.addEventListener("load", () => {
      const dataUrl = safeDataImage(reader.result);
      if (!dataUrl) {
        reject(new Error("Unsupported image data encoding"));
        return;
      }
      const probe = new Image();
      probe.addEventListener("load", () => {
        resolve({ dataUrl, width: probe.naturalWidth || 0, height: probe.naturalHeight || 0 });
      });
      probe.addEventListener("error", () => {
        resolve({ dataUrl, width: 0, height: 0 });
      });
      probe.src = dataUrl;
    });
    reader.readAsDataURL(file);
  });
}

async function parseApiResponse(res) {
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(body?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.payload = body;
    throw err;
  }
  return body;
}

function requestJson(path, options = {}) {
  const hasBody = options.body !== undefined;
  return fetch(path, {
    method: options.method || "GET",
    body: hasBody && typeof options.body !== "string" ? JSON.stringify(options.body) : options.body,
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
    },
  }).then(parseApiResponse);
}

function requestMultipart(path, formData) {
  return fetch(path, {
    method: "POST",
    body: formData,
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  }).then(parseApiResponse);
}

function requestBinary(path, mimeType, file) {
  return fetch(path, {
    method: "POST",
    body: file,
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      "Content-Type": mimeType,
    },
  }).then(parseApiResponse);
}

function formatDateTime(msOrIso) {
  if (!msOrIso) return "";
  const d = new Date(msOrIso);
  if (Number.isNaN(d.getTime())) return String(msOrIso);
  return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

function buildStat(label, value) {
  return el("div", { className: "bsky-stat" }, el("strong", {}, label), el("span", {}, String(value ?? "-")));
}

function attachGraphemeCounter(textarea, countNode, onChange) {
  const sync = () => {
    const len = graphemeLength(textarea.value);
    const over = len > MAX_GRAPHEMES;
    countNode.textContent = `${len} / ${MAX_GRAPHEMES} graphemes`;
    countNode.className = over ? "bsky-count bsky-over" : "bsky-count";
    if (onChange) onChange(len, over);
  };
  textarea.addEventListener("input", sync);
  sync();
  return sync;
}

export function mountBlueskyAdmin({ container, statusEl, countEl }) {
  let showAllReady = false;
  let lastActionNote = "";
  let settingsExpanded = false;
  let composerState = {
    text: "",
    embedType: "none",
    essayPath: "",
    linkUrl: "",
    title: "",
    description: "",
    thumbFile: null,
    thumbPreview: null,
    images: [],
  };

  function setNote(text, isError = false) {
    lastActionNote = text || "";
    const bar = container.querySelector("#bsky-feedback");
    if (bar) {
      bar.textContent = lastActionNote;
      bar.className = isError ? "bsky-error" : "bsky-note";
    }
    if (statusEl && text) {
      statusEl.textContent = text;
    }
  }

  function resetComposer() {
    composerState = {
      text: "",
      embedType: "none",
      essayPath: "",
      linkUrl: "",
      title: "",
      description: "",
      thumbFile: null,
      thumbPreview: null,
      images: [],
    };
  }

  function renderReadySection(data, reload) {
    const ready = Array.isArray(data.ready) ? data.ready : [];
    const section = el("section", { className: "bsky-section" });
    section.append(
      el("h2", {}, `Ready to publish (${ready.length})`),
      el(
        "p",
        { className: "bsky-note" },
        "No automatic posting cron is active. Newly deployed essays appear here for review, text edits, and manual publishing with their share card thumbnail.",
      ),
    );

    if (!data.baselineSeeded && ready.length > 5) {
      const warn = el(
        "div",
        { className: "bsky-stat" },
        el(
          "p",
          { className: "bsky-note" },
          `Baseline has not been seeded yet (${ready.length} existing essays are listed as ready). Seed existing essays first so back-catalog articles are marked seeded instead of queued all at once.`,
        ),
      );
      const seedNowBtn = el("button", {
        type: "button",
        onClick: async () => {
          seedNowBtn.disabled = true;
          try {
            const res = await requestJson("/api/admin/bluesky/seed", { method: "POST", body: {} });
            await reload(`Seeded ${res.seededCount} existing essays.`);
          } catch (err) {
            setNote(`Seed failed: ${err.message}`, true);
            seedNowBtn.disabled = false;
          }
        },
      }, "Seed existing essays as baseline");
      warn.append(el("div", { className: "mod-actions" }, seedNowBtn));
      section.append(warn);
    }

    if (!ready.length) {
      section.append(el("p", { className: "bsky-note" }, "All deployed essays have already been seeded, skipped, or published."));
      return section;
    }

    const visible = showAllReady ? ready : ready.slice(0, INITIAL_READY_LIMIT);
    const list = el("ol", { className: "mod-list" });

    for (const item of visible) {
      const li = el("li", { className: "mod-item" });
      const meta = el(
        "p",
        { className: "mod-meta" },
        internalLink(item.href, item.title || item.href),
        item.date ? el("span", {}, item.date.slice(0, 10)) : null,
        el("span", {}, item.status === "failed" ? `failed (attempts: ${item.attempts})` : "new"),
        item.error ? el("span", { className: "bsky-error" }, item.error) : null,
      );

      const safeThumb = safePostPath(item.ogThumbPath);
      const thumbImg = safeThumb
        ? el("img", {
            className: "bsky-card-preview",
            src: safeThumb,
            alt: `Share card preview for ${item.title || item.href}`,
            loading: "lazy",
          })
        : null;

      const textarea = el("textarea", {
        className: "bsky-textarea",
        rows: 5,
        value: item.suggestedText || "",
      });
      const countNode = el("span", { className: "bsky-count" });
      const includeCardInput = el("input", { type: "checkbox", checked: true });
      const includeCardLabel = el("label", { className: "bsky-row" }, includeCardInput, el("span", {}, "Attach share card thumbnail"));
      const previewPre = el("pre", { className: "bsky-pre", hidden: true });

      const publishBtn = el("button", { type: "button" }, "Publish");
      const dryRunBtn = el("button", { type: "button" }, "Dry run");
      const skipBtn = el("button", { type: "button" }, "Skip");

      attachGraphemeCounter(textarea, countNode, (len, over) => {
        publishBtn.disabled = len === 0 || over;
      });

      const runEssayPublish = async (dryRun) => {
        const cleanHref = safePostPath(item.href);
        if (!cleanHref) {
          setNote("Invalid essay path.", true);
          return;
        }
        publishBtn.disabled = true;
        dryRunBtn.disabled = true;
        try {
          const out = await requestJson("/api/admin/bluesky/publish", {
            method: "POST",
            body: {
              mode: "essay",
              href: safePostPath(item.href),
              text: textarea.value,
              includeCard: includeCardInput.checked,
              force: item.status === "failed",
              dryRun,
            },
          });
          if (dryRun) {
            previewPre.hidden = false;
            previewPre.textContent = JSON.stringify(out, null, 2);
            setNote(`Dry run complete for ${cleanHref}.`);
          } else {
            await reload(`Published ${cleanHref} (${out.entry?.atUri || "done"}).`);
          }
        } catch (err) {
          setNote(`Publish failed: ${err.message}`, true);
        } finally {
          const len = graphemeLength(textarea.value);
          publishBtn.disabled = len === 0 || len > MAX_GRAPHEMES;
          dryRunBtn.disabled = false;
        }
      };

      publishBtn.addEventListener("click", () => runEssayPublish(false));
      dryRunBtn.addEventListener("click", () => runEssayPublish(true));
      skipBtn.addEventListener("click", async () => {
        const cleanHref = safePostPath(item.href);
        if (!cleanHref) {
          setNote("Invalid essay path.", true);
          return;
        }
        skipBtn.disabled = true;
        try {
          await requestJson("/api/admin/bluesky/skip", {
            method: "POST",
            body: { href: safePostPath(item.href), skipped: true },
          });
          await reload(`Skipped ${cleanHref}.`);
        } catch (err) {
          setNote(`Skip failed: ${err.message}`, true);
          skipBtn.disabled = false;
        }
      });

      const actions = el("div", { className: "mod-actions" }, publishBtn, dryRunBtn, skipBtn);
      li.append(meta, thumbImg, textarea, el("div", { className: "bsky-row" }, countNode, includeCardLabel), actions, previewPre);
      list.append(li);
    }

    section.append(list);

    if (ready.length > INITIAL_READY_LIMIT) {
      const toggleBtn = el("button", {
        type: "button",
        onClick: () => {
          showAllReady = !showAllReady;
          reload();
        },
      }, showAllReady ? "Show first 10 essays" : `Show all ${ready.length} ready essays`);
      section.append(el("div", { className: "mod-actions" }, toggleBtn));
    }

    return section;
  }

  function renderComposerSection(data, reload) {
    const essays = Array.isArray(data.essays) ? data.essays : [];
    const section = el("section", { className: "bsky-section" });
    section.append(
      el("h2", {}, "Custom post composer"),
      el("p", { className: "bsky-note" }, "Write a custom post with automatic URL, hashtag, and mention facets, plus an optional external link card or 1 to 4 images."),
    );

    const textarea = el("textarea", {
      id: "bsky-custom-text",
      className: "bsky-textarea",
      rows: 5,
      placeholder: "Write custom post copy (links, #tags, @handle.bsky.social mentions)...",
      value: composerState.text,
    });
    textarea.addEventListener("input", () => {
      composerState.text = textarea.value;
    });

    const countNode = el("span", { className: "bsky-count" });
    const dryRunPre = el("pre", { className: "bsky-pre", hidden: true });
    const publishBtn = el("button", { type: "button" }, "Publish custom post");
    const dryRunBtn = el("button", { type: "button" }, "Dry run");

    const updateButtons = () => {
      const len = graphemeLength(composerState.text);
      const over = len > MAX_GRAPHEMES;
      const missingImages = composerState.embedType === "images" && composerState.images.length === 0;
      publishBtn.disabled = len === 0 || over || missingImages;
      dryRunBtn.disabled = len === 0 || over;
    };

    attachGraphemeCounter(textarea, countNode, updateButtons);

    const modeGroup = el("div", { className: "bsky-row" });
    const modeOptions = [
      ["none", "Plain text / facets only"],
      ["external", "External link card"],
      ["images", "Images (1 to 4)"],
    ];

    const externalBox = el("div", { className: "bsky-col", hidden: composerState.embedType !== "external" });
    const imagesBox = el("div", { className: "bsky-col", hidden: composerState.embedType !== "images" });

    for (const [val, label] of modeOptions) {
      const radio = el("input", {
        type: "radio",
        name: "bsky-embed-mode",
        value: val,
        checked: composerState.embedType === val,
      });
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        composerState.embedType = val;
        externalBox.hidden = val !== "external";
        imagesBox.hidden = val !== "images";
        updateButtons();
      });
      modeGroup.append(el("label", { className: "bsky-row" }, radio, el("span", {}, label)));
    }

    // External card controls
    const essaySelect = el("select", { className: "bsky-input" }, el("option", { value: "" }, "Optional: prefill card from an essay (auto /og thumbnail)"));
    for (const essay of essays) {
      const opt = el("option", { value: essay.href }, `${essay.title} (${essay.href})`);
      if (composerState.essayPath === essay.href) opt.selected = true;
      essaySelect.append(opt);
    }

    const linkUrlInput = el("input", {
      className: "bsky-input",
      type: "url",
      placeholder: "https://aifoc.us/...",
      value: composerState.linkUrl,
    });
    const titleInput = el("input", {
      className: "bsky-input",
      type: "text",
      maxLength: 120,
      placeholder: "Link card title",
      value: composerState.title,
    });
    const descInput = el("textarea", {
      className: "bsky-textarea",
      rows: 2,
      maxLength: 280,
      placeholder: "Link card description",
      value: composerState.description,
    });

    linkUrlInput.addEventListener("input", () => {
      composerState.linkUrl = linkUrlInput.value;
    });
    titleInput.addEventListener("input", () => {
      composerState.title = titleInput.value;
    });
    descInput.addEventListener("input", () => {
      composerState.description = descInput.value;
    });

    const thumbPreviewImg = el("img", {
      className: "bsky-card-preview",
      alt: "External card thumbnail preview",
      hidden: true,
    });
    const refreshThumbPreview = () => {
      const essayMatch = essays.find((e) => e.href === composerState.essayPath);
      const shown = safeImagePreview(thumbPreviewImg, composerState.thumbPreview, essayMatch?.ogThumbPath);
      thumbPreviewImg.hidden = !shown;
    };
    refreshThumbPreview();

    essaySelect.addEventListener("change", () => {
      const chosen = essays.find((e) => e.href === essaySelect.value);
      composerState.essayPath = chosen ? chosen.href : "";
      if (chosen) {
        composerState.linkUrl = chosen.url || "";
        composerState.title = chosen.title || "";
        linkUrlInput.value = composerState.linkUrl;
        titleInput.value = composerState.title;
      }
      refreshThumbPreview();
    });

    const thumbFileInput = el("input", {
      type: "file",
      accept: "image/jpeg,image/png,image/webp",
    });
    const clearThumbBtn = el("button", {
      type: "button",
      onClick: () => {
        composerState.thumbFile = null;
        composerState.thumbPreview = null;
        thumbFileInput.value = "";
        refreshThumbPreview();
      },
    }, "Clear custom thumb");

    thumbFileInput.addEventListener("change", async () => {
      const file = thumbFileInput.files?.[0];
      if (!file) return;
      const mime = String(file.type || "").toLowerCase();
      if (!POST_MIMES.has(mime)) {
        setNote("Thumbnail must be JPEG, PNG, or WebP.", true);
        thumbFileInput.value = "";
        return;
      }
      if (file.size <= 0 || file.size >= MAX_THUMB_BYTES) {
        setNote(`Thumbnail must be under ${MAX_THUMB_BYTES} bytes.`, true);
        thumbFileInput.value = "";
        return;
      }
      try {
        const read = await readImageDataUrl(file);
        composerState.thumbFile = file;
        composerState.thumbPreview = read.dataUrl;
        refreshThumbPreview();
      } catch (err) {
        setNote(err.message, true);
      }
    });

    externalBox.append(
      el("label", {}, "Prefill essay card", essaySelect),
      el("label", {}, "Link URL (https)", linkUrlInput),
      el("label", {}, "Card title", titleInput),
      el("label", {}, "Card description", descInput),
      el("div", { className: "bsky-row" }, el("label", {}, "Custom thumbnail (optional, < 976 KB)", thumbFileInput), clearThumbBtn),
      thumbPreviewImg,
    );

    // Image list controls (1-4 images)
    const imageListEl = el("div", { className: "bsky-col" });
    const renderImageItems = () => {
      imageListEl.replaceChildren();
      composerState.images.forEach((imgItem, idx) => {
        const thumb = el("img", { alt: imgItem.alt || `Selected image ${idx + 1}` });
        safeImagePreview(thumb, imgItem.dataUrl, null);
        const altInput = el("input", {
          className: "bsky-input",
          type: "text",
          maxLength: MAX_ALT_GRAPHEMES,
          placeholder: "Alt text (describe the image)",
          value: imgItem.alt,
        });
        altInput.addEventListener("input", () => {
          imgItem.alt = altInput.value;
        });
        const dimsText = imgItem.width && imgItem.height ? `${imgItem.width}x${imgItem.height}` : "dimensions unknown";
        const moveUp = el("button", {
          type: "button",
          disabled: idx === 0,
          onClick: () => {
            const copy = [...composerState.images];
            [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
            composerState.images = copy;
            renderImageItems();
          },
        }, "Up");
        const removeBtn = el("button", {
          type: "button",
          onClick: () => {
            composerState.images = composerState.images.filter((_, i) => i !== idx);
            renderImageItems();
            updateButtons();
          },
        }, "Remove");

        imageListEl.append(
          el(
            "div",
            { className: "bsky-image-item" },
            thumb,
            el(
              "div",
              { className: "bsky-image-meta" },
              el("span", { className: "bsky-note" }, `${imgItem.file.name} (${imgItem.file.size} bytes, ${dimsText})`),
              altInput,
              el("div", { className: "mod-actions" }, moveUp, removeBtn),
            ),
          ),
        );
      });
    };
    renderImageItems();

    const imagesInput = el("input", {
      type: "file",
      accept: "image/jpeg,image/png,image/webp",
      multiple: true,
    });
    imagesInput.addEventListener("change", async () => {
      const files = Array.from(imagesInput.files || []);
      imagesInput.value = "";
      for (const file of files) {
        if (composerState.images.length >= MAX_IMAGES) {
          setNote(`At most ${MAX_IMAGES} images are allowed per post.`, true);
          break;
        }
        const mime = String(file.type || "").toLowerCase();
        if (!POST_MIMES.has(mime)) {
          setNote(`${file.name}: must be JPEG, PNG, or WebP.`, true);
          continue;
        }
        if (file.size <= 0 || file.size >= MAX_THUMB_BYTES) {
          setNote(`${file.name}: must be under ${MAX_THUMB_BYTES} bytes.`, true);
          continue;
        }
        try {
          const meta = await readImageDataUrl(file);
          composerState.images.push({
            file,
            dataUrl: meta.dataUrl,
            width: meta.width,
            height: meta.height,
            alt: "",
          });
        } catch (err) {
          setNote(err.message, true);
        }
      }
      renderImageItems();
      updateButtons();
    });

    imagesBox.append(
      el("label", {}, `Add images (up to ${MAX_IMAGES}, JPEG/PNG/WebP under ${MAX_THUMB_BYTES} bytes each)`, imagesInput),
      imageListEl,
    );

    const submitCustom = async (dryRun) => {
      publishBtn.disabled = true;
      dryRunBtn.disabled = true;
      try {
        let out;
        const needsMultipart =
          (composerState.embedType === "images" && composerState.images.length > 0) ||
          (composerState.embedType === "external" && composerState.thumbFile);

        if (needsMultipart) {
          const form = new FormData();
          form.set("text", composerState.text);
          form.set("embedType", composerState.embedType);
          form.set("dryRun", dryRun ? "true" : "false");
          if (composerState.embedType === "external") {
            form.set("linkUrl", composerState.linkUrl.trim());
            form.set("title", composerState.title.trim());
            form.set("description", composerState.description.trim());
            if (composerState.essayPath) form.set("essayPath", composerState.essayPath);
            if (composerState.thumbFile) form.set("thumb", composerState.thumbFile, composerState.thumbFile.name);
          } else if (composerState.embedType === "images") {
            for (const item of composerState.images) {
              form.append("images", item.file, item.file.name);
              form.append("alts", item.alt || "");
              form.append("widths", String(item.width || 0));
              form.append("heights", String(item.height || 0));
            }
          }
          out = await requestMultipart("/api/admin/bluesky/publish", form);
        } else {
          const embed =
            composerState.embedType === "external"
              ? {
                  type: "external",
                  uri: composerState.linkUrl.trim(),
                  title: composerState.title.trim(),
                  description: composerState.description.trim(),
                  essayPath: composerState.essayPath,
                }
              : { type: "none" };
          out = await requestJson("/api/admin/bluesky/publish", {
            method: "POST",
            body: {
              mode: "custom",
              text: composerState.text,
              embed,
              dryRun,
            },
          });
        }

        if (dryRun) {
          dryRunPre.hidden = false;
          dryRunPre.textContent = JSON.stringify(out, null, 2);
          setNote("Custom post dry run complete.");
        } else {
          resetComposer();
          await reload(`Published custom post (${out.entry?.atUri || "done"}).`);
        }
      } catch (err) {
        setNote(`Custom post failed: ${err.message}`, true);
      } finally {
        updateButtons();
      }
    };

    publishBtn.addEventListener("click", () => submitCustom(false));
    dryRunBtn.addEventListener("click", () => submitCustom(true));
    updateButtons();

    section.append(
      textarea,
      el("div", { className: "bsky-row" }, countNode),
      modeGroup,
      externalBox,
      imagesBox,
      el("div", { className: "mod-actions" }, publishBtn, dryRunBtn),
      dryRunPre,
    );
    return section;
  }

  function renderHistoryAndCatalog(data, reload) {
    const history = Array.isArray(data.history) ? data.history : [];
    const essays = Array.isArray(data.essays) ? data.essays : [];
    const section = el("section", { className: "bsky-section" });
    section.append(el("h2", {}, `Recent history (${history.length})`));

    if (!history.length) {
      section.append(el("p", { className: "bsky-note" }, "No Bluesky posts or skipped items recorded yet."));
    } else {
      const list = el("ol", { className: "mod-list" });
      for (const row of history) {
        const li = el("li", { className: "mod-item" });
        const linkNode = row.kind === "essay" ? internalLink(row.href, row.title || row.href) : el("strong", {}, row.title || row.href);
        const viewNode = row.web_url ? extLink(row.web_url, "View on Bluesky") : null;
        const meta = el(
          "p",
          { className: "mod-meta" },
          el("span", {}, row.kind || "essay"),
          linkNode,
          el("span", {}, `${row.status}${row.embed_kind && row.embed_kind !== "none" ? ` (${row.embed_kind})` : ""}`),
          el("span", {}, formatDateTime(row.posted_at || row.updated_at)),
          viewNode,
        );
        li.append(meta);
        if (row.post_text) li.append(el("p", {}, row.post_text));
        if (row.error) li.append(el("p", { className: "bsky-error" }, row.error));
        if (row.kind === "essay" && row.status === "skipped") {
          const unskipBtn = el("button", {
            type: "button",
            onClick: async () => {
              const cleanHref = safePostPath(row.href);
              if (!cleanHref) {
                setNote("Invalid essay path.", true);
                return;
              }
              unskipBtn.disabled = true;
              try {
                await requestJson("/api/admin/bluesky/skip", {
                  method: "POST",
                  body: { href: safePostPath(row.href), skipped: false },
                });
                await reload(`Restored ${cleanHref} to ready queue.`);
              } catch (err) {
                setNote(`Restore failed: ${err.message}`, true);
                unskipBtn.disabled = false;
              }
            },
          }, "Move back to ready");
          li.append(el("div", { className: "mod-actions" }, unskipBtn));
        }
        list.append(li);
      }
      section.append(list);
    }

    const catalogDetails = el("details", { className: "bsky-details" });
    catalogDetails.append(el("summary", {}, `All deployed essays (${essays.length})`));
    const catalogList = el("ol", { className: "mod-list" });
    for (const essay of essays) {
      const li = el("li", { className: "mod-item" });
      const meta = el(
        "p",
        { className: "mod-meta" },
        internalLink(essay.href, essay.title || essay.href),
        el("span", {}, essay.status),
        essay.webUrl ? extLink(essay.webUrl, "View on Bluesky") : null,
      );
      const actions = el("div", { className: "mod-actions" });
      if (essay.status === "skipped" || essay.status === "seeded") {
        actions.append(
          el("button", {
            type: "button",
            onClick: async () => {
              const cleanHref = safePostPath(essay.href);
              if (!cleanHref) {
                setNote("Invalid essay path.", true);
                return;
              }
              try {
                await requestJson("/api/admin/bluesky/skip", {
                  method: "POST",
                  body: { href: safePostPath(essay.href), skipped: false },
                });
                await reload(`Moved ${cleanHref} to ready list.`);
              } catch (err) {
                setNote(`Action failed: ${err.message}`, true);
              }
            },
          }, "Mark ready"),
        );
      }
      actions.append(
        el("button", {
          type: "button",
          onClick: () => {
            composerState.embedType = "external";
            composerState.essayPath = essay.href;
            composerState.linkUrl = essay.url || "";
            composerState.title = essay.title || "";
            if (!composerState.text.trim()) {
              composerState.text = `${essay.title}\n\n${essay.url}`;
            }
            reload(`Prefilled composer from ${essay.href}.`);
            const target = container.querySelector("#bsky-custom-text");
            if (target) target.focus();
          },
        }, "Prefill composer"),
      );
      li.append(meta, actions);
      catalogList.append(li);
    }
    catalogDetails.append(catalogList);
    section.append(catalogDetails);
    return section;
  }

  function renderSettingsSection(data, pdsData, reload) {
    const isOpen = settingsExpanded || !data.configured || location.hash === "#atproto";
    const details = el("details", { className: "bsky-details", open: isOpen });
    details.addEventListener("toggle", () => {
      settingsExpanded = details.open;
    });
    details.append(el("summary", {}, "Identity, Self-Hosted Micro-PDS & ATProto OAuth Settings"));

    // A. Self-Hosted Micro-PDS
    const pdsSub = el("div", { className: "bsky-section" });
    pdsSub.append(el("h3", {}, "Self-hosted did:web Micro-PDS (ATPROTO_PDS)"));
    if (!pdsData?.ok && !data.selfHosted?.available) {
      pdsSub.append(
        el("p", { className: "bsky-note" }, data.selfHosted?.error || "ATPROTO_PDS Durable Object binding is not configured on this environment."),
      );
    } else {
      const ident = pdsData?.identity || data.selfHosted || {};
      const profile = pdsData?.profile || {};
      const statsGrid = el(
        "div",
        { className: "bsky-grid" },
        buildStat("DID", ident.did || "-"),
        buildStat("Handle", ident.handle || "-"),
        buildStat("Records / Posts / Blobs", `${ident.recordsCount ?? 0} / ${ident.postsCount ?? 0} / ${ident.blobsCount ?? 0}`),
        buildStat("Firehose seq / Subscribers", `${ident.firehoseSeq ?? 0} / ${ident.connectedSubscribers ?? 0}`),
        buildStat(
          "Last relay crawl",
          ident.lastCrawlStatus ? `${ident.lastCrawlStatus} (${formatDateTime(ident.lastCrawlAt)})` : "None",
        ),
      );
      const wellKnownLinks = el(
        "p",
        { className: "mod-meta" },
        internalLink("/.well-known/did.json", "did.json"),
        internalLink("/.well-known/atproto-did", "atproto-did"),
        internalLink("/xrpc/_health", "xrpc/_health"),
      );
      pdsSub.append(statsGrid, wellKnownLinks);
      if (ident.lastCrawlError) {
        pdsSub.append(el("p", { className: "bsky-error" }, `Last crawl error: ${ident.lastCrawlError}`));
      }

      const displayInput = el("input", {
        className: "bsky-input",
        type: "text",
        maxLength: 64,
        value: profile.displayName || "",
        placeholder: pdsData?.recommendedProfile?.displayName || "AI Focus",
      });
      const descInput = el("textarea", {
        className: "bsky-textarea",
        rows: 3,
        maxLength: 256,
        value: profile.description || "",
        placeholder: pdsData?.recommendedProfile?.description || "",
      });

      const avatarImg = el("img", {
        className: "bsky-avatar-preview",
        alt: "Micro-PDS avatar preview",
        hidden: !safePostPath(pdsData?.avatarPath),
      });
      if (safePostPath(pdsData?.avatarPath)) {
        safeImagePreview(avatarImg, null, pdsData.avatarPath);
      }

      const bannerImg = el("img", {
        className: "bsky-banner-preview",
        alt: "Micro-PDS banner preview",
        hidden: !safePostPath(pdsData?.bannerPath),
      });
      if (safePostPath(pdsData?.bannerPath)) {
        safeImagePreview(bannerImg, null, pdsData.bannerPath);
      }

      const uploadSlotImage = async (slot, inputEl) => {
        const file = inputEl.files?.[0];
        inputEl.value = "";
        if (!file) return;
        const mime = String(file.type || "").toLowerCase();
        if (!PDS_MIMES.has(mime)) {
          setNote(`PDS ${slot} must be image/jpeg or image/png.`, true);
          return;
        }
        if (file.size <= 0 || file.size > MAX_PDS_IMAGE_BYTES) {
          setNote(`PDS ${slot} must be <= ${MAX_PDS_IMAGE_BYTES} bytes.`, true);
          return;
        }
        try {
          await requestBinary(`/api/admin/pds/profile-image?slot=${slot}`, mime, file);
          await reload(`Updated PDS ${slot}.`);
        } catch (err) {
          setNote(`PDS ${slot} upload failed: ${err.message}`, true);
        }
      };

      const avatarFileInput = el("input", { type: "file", accept: "image/jpeg,image/png" });
      avatarFileInput.addEventListener("change", () => uploadSlotImage("avatar", avatarFileInput));

      const bannerFileInput = el("input", { type: "file", accept: "image/jpeg,image/png" });
      bannerFileInput.addEventListener("change", () => uploadSlotImage("banner", bannerFileInput));

      const updateProfile = async (payload, okMsg) => {
        try {
          await requestJson("/api/admin/pds/profile", { method: "POST", body: payload });
          await reload(okMsg);
        } catch (err) {
          setNote(`Profile update failed: ${err.message}`, true);
        }
      };

      pdsSub.append(
        el(
          "div",
          { className: "bsky-col" },
          el("label", {}, "Profile displayName (max 64)", displayInput),
          el("label", {}, "Profile description (max 256)", descInput),
          el(
            "div",
            { className: "mod-actions" },
            el("button", { type: "button", onClick: () => updateProfile({ displayName: displayInput.value, description: descInput.value }, "Saved micro-PDS profile.") }, "Save profile"),
            el("button", { type: "button", onClick: () => updateProfile({ applyDefaults: true }, "Applied recommended profile defaults.") }, "Apply recommended defaults"),
            el("button", {
              type: "button",
              onClick: async () => {
                try {
                  const res = await requestJson("/api/admin/pds/crawl", { method: "POST", body: {} });
                  await reload(`Relay crawl (${res.relay}): ${res.status}${res.error ? ` - ${res.error}` : ""}`);
                } catch (err) {
                  setNote(`Relay crawl failed: ${err.message}`, true);
                }
              },
            }, "Request relay crawl"),
          ),
          el("div", { className: "bsky-row" }, avatarImg, el("label", {}, "Upload avatar (JPEG/PNG <= 1 MB)", avatarFileInput), el("button", { type: "button", onClick: () => updateProfile({ useDefaultAvatar: true }, "Applied default avatar.") }, "Use default avatar"), el("button", { type: "button", onClick: () => updateProfile({ clearAvatar: true }, "Cleared avatar.") }, "Clear avatar")),
          el("div", { className: "bsky-col" }, bannerImg, el("div", { className: "bsky-row" }, el("label", {}, "Upload banner (JPEG/PNG <= 1 MB)", bannerFileInput), el("button", { type: "button", onClick: () => updateProfile({ useDefaultBanner: true }, "Applied default banner.") }, "Use default banner"), el("button", { type: "button", onClick: () => updateProfile({ clearBanner: true }, "Cleared banner.") }, "Clear banner"))),
        ),
      );
    }
    details.append(pdsSub);

    // B. External ATProto OAuth 2.1 (DPoP)
    const oauthSub = el("div", { className: "bsky-section" });
    oauthSub.append(
      el("h3", {}, "External ATProto OAuth 2.1 (DPoP)"),
      el("p", { className: "bsky-note" }, `Client ID: ${data.clientId || "-"}`),
      el("p", { className: "bsky-note" }, `Redirect URI: ${data.redirectUri || "-"}`),
    );

    if (data.oauth?.connected) {
      oauthSub.append(
        el(
          "div",
          { className: "bsky-grid" },
          buildStat("Connected handle", data.oauth.handle || data.oauth.did),
          buildStat("DID", data.oauth.did),
          buildStat("PDS", data.oauth.pdsUrl),
          buildStat("Token expires", formatDateTime(data.oauth.expiresAt)),
        ),
        el("div", { className: "mod-actions" }, el("button", {
          type: "button",
          onClick: async () => {
            try {
              await requestJson("/api/admin/atproto/disconnect", { method: "POST", body: {} });
              await reload("Disconnected ATProto OAuth session.");
            } catch (err) {
              setNote(`Disconnect failed: ${err.message}`, true);
            }
          },
        }, "Disconnect OAuth session")),
      );
    }

    const oauthInput = el("input", {
      className: "bsky-input",
      type: "text",
      placeholder: "Handle, DID, or PDS URL (e.g. paul.kinlan.me or https://bsky.social)",
    });
    const connectForm = el("form", {
      className: "bsky-row",
      onSubmit: async (event) => {
        event.preventDefault();
        const input = oauthInput.value.trim();
        if (!input) {
          setNote("Enter a handle, DID, or PDS URL.", true);
          return;
        }
        try {
          const res = await requestJson("/api/admin/atproto/connect", {
            method: "POST",
            body: { input },
          });
          const targetUrl = safeHref(res.authorizeUrl);
          if (!targetUrl) {
            setNote("Received an unsafe authorization URL.", true);
            return;
          }
          window.location.assign(targetUrl);
        } catch (err) {
          setNote(`OAuth connect failed: ${err.message}`, true);
        }
      },
    }, oauthInput, el("button", { type: "submit" }, data.oauth?.connected ? "Switch OAuth account" : "Connect ATProto account"));
    oauthSub.append(connectForm);
    details.append(oauthSub);

    // C. Domain DID override
    const didSub = el("div", { className: "bsky-section" });
    didSub.append(
      el("h3", {}, "Domain Handle (/.well-known/atproto-did)"),
      el(
        "p",
        { className: "bsky-note" },
        `Current domain DID: ${data.domainDid?.did || "none (falling back to self-hosted micro-PDS when bound)"} (source: ${data.domainDid?.source || "none"})`,
      ),
    );

    const didInput = el("input", {
      className: "bsky-input",
      type: "text",
      value: data.domainDid?.did || "",
      placeholder: "did:plc:... or did:web:... (leave blank to clear D1 override)",
    });
    const didForm = el("form", {
      className: "bsky-row",
      onSubmit: async (event) => {
        event.preventDefault();
        try {
          const res = await requestJson("/api/admin/atproto/did", {
            method: "POST",
            body: { did: didInput.value.trim() },
          });
          await reload(res.did ? `Saved domain DID override: ${res.did}` : "Cleared domain DID override.");
        } catch (err) {
          setNote(`Domain DID save failed: ${err.message}`, true);
        }
      },
    }, didInput, el("button", { type: "submit" }, "Save domain DID"));

    didSub.append(
      didForm,
      el(
        "p",
        { className: "bsky-note" },
        `Publisher mode override: ${data.publisherModeVar || "none (uses connected ATProto OAuth session, or self-hosted micro-PDS by default)"}.`,
      ),
    );
    details.append(didSub);

    return details;
  }

  function renderSummarySection(data, reload) {
    const section = el("section", { className: "bsky-section" });
    const counts = data.counts || {};
    section.append(
      el(
        "div",
        { className: "bsky-grid" },
        buildStat("Active mode", data.modeLabel || "Unconfigured"),
        buildStat("Handle / DID", [data.handle, data.did].filter(Boolean).join(" / ") || "-"),
        buildStat("PDS", data.pds || "-"),
        buildStat("Counts (ready / posted / seeded / skipped / failed)", `${counts.ready ?? 0} / ${counts.posted ?? 0} / ${counts.seeded ?? 0} / ${counts.skipped ?? 0} / ${counts.failed ?? 0}`),
      ),
    );

    const seedBtn = el("button", {
      type: "button",
      onClick: async () => {
        seedBtn.disabled = true;
        try {
          const res = await requestJson("/api/admin/bluesky/seed", { method: "POST", body: {} });
          await reload(`Seeded ${res.seededCount} existing essays (${res.totalEssays} total).`);
        } catch (err) {
          setNote(`Seed failed: ${err.message}`, true);
          seedBtn.disabled = false;
        }
      },
    }, "Seed existing essays as baseline");

    const refreshBtn = el("button", {
      type: "button",
      onClick: () => reload("Refreshed Bluesky status."),
    }, "Refresh");

    const actions = el("div", { className: "mod-actions" }, seedBtn, refreshBtn);
    if (data.selfHosted?.available) {
      const crawlBtn = el("button", {
        type: "button",
        onClick: async () => {
          crawlBtn.disabled = true;
          try {
            const res = await requestJson("/api/admin/pds/crawl", { method: "POST", body: {} });
            await reload(`Relay crawl (${res.relay}): ${res.status}${res.error ? ` - ${res.error}` : ""}`);
          } catch (err) {
            setNote(`Crawl failed: ${err.message}`, true);
            crawlBtn.disabled = false;
          }
        },
      }, "Request relay crawl");
      actions.append(crawlBtn);
    }

    const feedback = el("p", { id: "bsky-feedback", className: "bsky-note", role: "status" }, lastActionNote);
    section.append(actions, feedback);
    return section;
  }

  async function load(noteOverride) {
    const data = await requestJson("/api/admin/bluesky");
    let pdsData = null;
    if (data.selfHosted?.available) {
      pdsData = await requestJson("/api/admin/pds").catch(() => null);
    }
    if (noteOverride !== undefined) lastActionNote = noteOverride;
    const readyCount = Number(data.counts?.ready || 0);
    if (countEl) countEl.textContent = readyCount ? `(${readyCount})` : "";
    if (statusEl) {
      statusEl.textContent = `Signed in as ${data.moderator}. Mode: ${data.modeLabel || "Unconfigured"}. ${readyCount} ready, ${data.counts?.posted || 0} posted.`;
    }

    const reload = (msg) => load(msg);
    container.replaceChildren(
      renderSummarySection(data, reload),
      renderReadySection(data, reload),
      renderComposerSection(data, reload),
      renderHistoryAndCatalog(data, reload),
      renderSettingsSection(data, pdsData, reload),
    );
  }

  return { load };
}
