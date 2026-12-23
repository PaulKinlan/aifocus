// Bluesky and ATProto management panel for /admin/.
// Builds all UI via DOM APIs only; never assembles HTML markup strings.

import { safeHref, safePostPath } from "./safe-href.js";

const MAX_GRAPHEMES = 300;
const MAX_THREAD_POSTS = 10;
const MAX_THUMB_BYTES = 976_560;
const MAX_PDS_IMAGE_BYTES = 1_000_000;
const MAX_IMAGES = 4;
const MAX_ALT_GRAPHEMES = 2000;
const INITIAL_READY_LIMIT = 10;

const POST_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const PDS_MIMES = new Set(["image/jpeg", "image/png"]);
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

const THREADGATE_OPTIONS = [
  ["everyone", "Anyone can reply"],
  ["mentioned", "Mentioned accounts only"],
  ["following", "Accounts you follow"],
  ["mentioned_and_following", "Mentioned + accounts you follow"],
  ["nobody", "Nobody can reply"],
];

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

function formatLocalTime(ms) {
  return new Date(ms).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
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

function makeThreadgateSelect(initialValue, onChange) {
  const select = el("select", { className: "bsky-select" });
  for (const [val, label] of THREADGATE_OPTIONS) {
    const opt = el("option", { value: val }, label);
    if (initialValue === val) opt.selected = true;
    select.append(opt);
  }
  select.addEventListener("change", () => onChange(select.value));
  return select;
}

export function mountBlueskyAdmin({ container, statusEl, countEl }) {
  let showAllReady = false;
  let readyFilter = "all";
  let lastActionNote = "";
  let settingsExpanded = false;
  const openPanels = new Set();
  const closedPanels = new Set();
  let composerState = {
    posts: [""],
    embedType: "none",
    essayPath: "",
    linkUrl: "",
    title: "",
    description: "",
    quoteInput: "",
    threadgate: "everyone",
    disableQuotes: false,
    activeDraftId: null,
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
      posts: [""],
      embedType: "none",
      essayPath: "",
      linkUrl: "",
      title: "",
      description: "",
      quoteInput: "",
      threadgate: "everyone",
      disableQuotes: false,
      activeDraftId: null,
      thumbFile: null,
      thumbPreview: null,
      images: [],
    };
  }

  function renderReadySection(data, reload) {
    const allReady = Array.isArray(data.ready) ? data.ready : [];
    const essayCount = allReady.filter((r) => (r.kind || "essay") === "essay").length;
    const labCount = allReady.filter((r) => r.kind === "lab").length;
    const filtered = readyFilter === "all"
      ? allReady
      : allReady.filter((r) => (r.kind || "essay") === readyFilter);

    const section = el("section", { className: "bsky-section" });
    section.append(
      el("h2", {}, `Ready to post (${allReady.length})`),
      el(
        "p",
        { className: "bsky-note" },
        "Labs wait here until you post or skip them. New essays wait here for an hour before they post automatically, so you can edit or stop them; any that fail show here with the error. Tap an item to review its post.",
      ),
    );

    const filterTabs = el("div", { className: "bsky-filter-tabs", role: "group", "aria-label": "Filter ready queue by kind" });
    for (const [key, label] of [
      ["all", `All (${allReady.length})`],
      ["essay", `Essays (${essayCount})`],
      ["lab", `Labs (${labCount})`],
    ]) {
      filterTabs.append(
        el("button", {
          type: "button",
          "aria-pressed": String(readyFilter === key),
          onClick: () => {
            readyFilter = key;
            showAllReady = false;
            reload();
          },
        }, label),
      );
    }
    section.append(filterTabs);

    if (!data.baselineSeeded && allReady.length > 5) {
      const warn = el(
        "div",
        { className: "bsky-stat" },
        el(
          "p",
          { className: "bsky-note" },
          `Baseline has not been seeded yet (${allReady.length} existing items are listed as ready). Seed existing essays and labs first so back-catalog items are marked seeded instead of queued all at once.`,
        ),
      );
      const seedNowBtn = el("button", {
        type: "button",
        onClick: async () => {
          seedNowBtn.disabled = true;
          try {
            const res = await requestJson("/api/admin/bluesky/seed", { method: "POST", body: {} });
            await reload(`Seeded ${res.seededCount} existing items.`);
          } catch (err) {
            setNote(`Seed failed: ${err.message}`, true);
            seedNowBtn.disabled = false;
          }
        },
      }, "Seed existing essays and labs as baseline");
      warn.append(el("div", { className: "mod-actions" }, seedNowBtn));
      section.append(warn);
    }

    if (!filtered.length) {
      section.append(el("p", { className: "bsky-note" }, "No ready items match this filter."));
      return section;
    }

    const visible = showAllReady ? filtered : filtered.slice(0, INITIAL_READY_LIMIT);
    const list = el("ol", { className: "mod-list" });

    for (const item of visible) {
      const li = el("li", { className: "mod-item bsky-ready-item" });
      const statusText = item.status === "failed"
        ? `failed (attempts: ${item.attempts})`
        : item.status === "scheduled"
          ? item.postAfter
            ? `posts automatically after ${formatLocalTime(item.postAfter)}`
            : "waiting for the draft email to be sent"
          : item.status === "seeded"
            ? "not posted yet"
            : item.status || "new";
      const summaryRow = el(
        "summary",
        { className: "bsky-ready-summary" },
        el("span", { className: "bsky-badge" }, item.kind || "essay"),
        el("strong", {}, item.title || item.href),
        el(
          "span",
          { className: "bsky-note" },
          [item.date ? item.date.slice(0, 10) : "", item.track || "", statusText].filter(Boolean).join(" · "),
        ),
      );
      const meta = el(
        "p",
        { className: "mod-meta" },
        internalLink(item.href, "Open page"),
        item.keepsDate ? el("span", {}, `Keeps its original date, ${item.keepsDate}`) : null,
        item.error ? el("span", { className: "bsky-error" }, item.error) : null,
      );

      const safeThumb = safePostPath(item.ogThumbPath);
      const thumbImg = safeThumb
        ? el("img", {
            src: safeThumb,
            alt: "",
            loading: "lazy",
          })
        : null;
      const previewText = el("p", { className: "bsky-preview-text" });
      const previewCard = el(
        "div",
        { className: "bsky-preview-card" },
        thumbImg,
        el(
          "div",
          { className: "bsky-preview-card-body" },
          el("strong", {}, item.cardTitle || item.title || item.href),
          item.cardDescription ? el("span", {}, item.cardDescription) : null,
          el("span", { className: "bsky-note" }, (safeHref(item.url) || "").replace(/^https:\/\//, "")),
        ),
      );
      const postPreview = el(
        "div",
        { className: "bsky-preview", "aria-label": "How the post will look" },
        el("p", { className: "bsky-note" }, "Preview"),
        previewText,
        previewCard,
      );

      const textarea = el("textarea", {
        className: "bsky-textarea",
        rows: 4,
        value: item.suggestedText || "",
      });
      const countNode = el("span", { className: "bsky-count" });
      const includeCardInput = el("input", {
        type: "checkbox",
        checked: true,
        onChange: () => {
          previewCard.hidden = !includeCardInput.checked;
        },
      });
      const includeCardLabel = el("label", { className: "bsky-row" }, includeCardInput, el("span", {}, "Attach link card"));
      const syncPreview = () => {
        previewText.textContent = textarea.value;
      };
      textarea.addEventListener("input", syncPreview);
      syncPreview();

      const extraPosts = [];
      let itemThreadgate = "everyone";
      let itemDisableQuotes = false;
      const itemQuoteInput = el("input", {
        className: "bsky-input",
        type: "text",
        placeholder: "Optional quote URL or at:// URI",
      });
      const followUpListEl = el("div", { className: "bsky-col" });

      const publishBtn = el("button", { type: "button", className: "bsky-primary" }, "Post to Bluesky");
      const skipBtn = el("button", { type: "button" }, item.kind === "lab" ? "Don't post this lab" : item.status === "scheduled" ? "Stop this post" : "Skip");
      const saveBtn = item.status === "scheduled" ? el("button", { type: "button" }, "Save text for later") : null;
      saveBtn?.addEventListener("click", async () => {
        saveBtn.disabled = true;
        try {
          await requestJson("/api/admin/bluesky/autopost", { method: "POST", body: { href: safePostPath(item.href), text: textarea.value } });
          await reload("Saved. The new text will be posted automatically.");
        } catch (err) {
          setNote(`Save failed: ${err.message}`, true);
          saveBtn.disabled = false;
        }
      });

      const syncValid = () => {
        const leadLen = graphemeLength(textarea.value);
        const followInvalid = extraPosts.some((v) => {
          const l = graphemeLength(v);
          return l === 0 || l > MAX_GRAPHEMES;
        });
        const bad = leadLen === 0 || leadLen > MAX_GRAPHEMES || followInvalid;
        publishBtn.disabled = bad;
        if (saveBtn) saveBtn.disabled = leadLen === 0 || leadLen > MAX_GRAPHEMES;
      };

      const renderFollowUps = () => {
        followUpListEl.replaceChildren();
        extraPosts.forEach((val, idx) => {
          const ta = el("textarea", {
            className: "bsky-textarea",
            rows: 3,
            value: val,
            placeholder: `Thread reply ${idx + 2}...`,
          });
          const cnt = el("span", { className: "bsky-count" });
          ta.addEventListener("input", () => {
            extraPosts[idx] = ta.value;
            syncValid();
          });
          attachGraphemeCounter(ta, cnt, syncValid);
          const rm = el("button", {
            type: "button",
            onClick: () => {
              extraPosts.splice(idx, 1);
              renderFollowUps();
              syncValid();
            },
          }, "Remove reply");
          followUpListEl.append(
            el("div", { className: "bsky-thread-item" }, el("span", { className: "bsky-note" }, `Post ${idx + 2}`), ta, el("div", { className: "bsky-row" }, cnt, rm)),
          );
        });
      };

      const addFollowUpBtn = el("button", {
        type: "button",
        onClick: () => {
          if (1 + extraPosts.length >= MAX_THREAD_POSTS) {
            setNote(`Threads are limited to ${MAX_THREAD_POSTS} posts.`, true);
            return;
          }
          extraPosts.push("");
          renderFollowUps();
          syncValid();
        },
      }, "+ Add thread reply");

      const disableQuotesInput = el("input", {
        type: "checkbox",
        onChange: () => {
          itemDisableQuotes = disableQuotesInput.checked;
        },
      });
      const optionsDetails = el(
        "details",
        { className: "bsky-details" },
        el("summary", {}, "Thread replies, quote post & reply controls"),
        el(
          "div",
          { className: "bsky-col" },
          followUpListEl,
          el("div", { className: "mod-actions" }, addFollowUpBtn),
          el("label", {}, "Quote post (optional)", itemQuoteInput),
          el(
            "div",
            { className: "bsky-row" },
            el("label", { className: "bsky-row" }, "Who can reply", makeThreadgateSelect(itemThreadgate, (v) => { itemThreadgate = v; })),
            el("label", { className: "bsky-row" }, disableQuotesInput, el("span", {}, "Disable quote posts")),
          ),
        ),
      );

      attachGraphemeCounter(textarea, countNode, syncValid);

      const runEssayPublish = async () => {
        const cleanHref = safePostPath(item.href);
        if (!cleanHref) {
          setNote("Invalid item path.", true);
          return;
        }
        if (!window.confirm(`Post "${item.title || cleanHref}" to Bluesky now?`)) return;
        publishBtn.disabled = true;
        publishBtn.textContent = "Posting...";
        try {
          const out = await requestJson("/api/admin/bluesky/publish", {
            method: "POST",
            body: {
              mode: item.kind === "lab" ? "lab" : "essay",
              href: safePostPath(item.href),
              text: textarea.value,
              extraPosts: [...extraPosts],
              includeCard: includeCardInput.checked,
              quote: itemQuoteInput.value.trim(),
              threadgate: itemThreadgate,
              disableQuotes: itemDisableQuotes,
              force: item.status === "failed" || item.status === "deleted",
            },
          });
          await reload(`Posted ${item.title || cleanHref} to Bluesky.`);
        } catch (err) {
          setNote(`Post failed: ${err.message}`, true);
          publishBtn.textContent = "Post to Bluesky";
        } finally {
          syncValid();
        }
      };

      publishBtn.addEventListener("click", () => runEssayPublish());
      skipBtn.addEventListener("click", async () => {
        const cleanHref = safePostPath(item.href);
        if (!cleanHref) {
          setNote("Invalid item path.", true);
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

      const actions = el("div", { className: "mod-actions bsky-actions" }, publishBtn, saveBtn, skipBtn);
      const body = el(
        "div",
        { className: "bsky-col" },
        meta,
        el("label", { className: "bsky-col" }, "Post text", textarea),
        el("div", { className: "bsky-row" }, countNode, includeCardLabel),
        postPreview,
        optionsDetails,
        actions,
      );
      li.append(el("details", { className: "bsky-ready-details", open: item.status === "scheduled" }, summaryRow, body));
      list.append(li);
    }

    section.append(list);

    if (filtered.length > INITIAL_READY_LIMIT) {
      const toggleBtn = el("button", {
        type: "button",
        onClick: () => {
          showAllReady = !showAllReady;
          reload();
        },
      }, showAllReady ? "Show fewer" : `Show all ${filtered.length}`);
      section.append(el("div", { className: "mod-actions" }, toggleBtn));
    }

    return section;
  }

  function renderComposerSection(data, reload) {
    const catalog = Array.isArray(data.catalog) ? data.catalog : Array.isArray(data.essays) ? data.essays : [];
    const drafts = Array.isArray(data.drafts) ? data.drafts : [];
    const section = el("section", { className: "bsky-section" });
    section.append(
      el("h2", {}, "Custom post & thread composer"),
      el(
        "p",
        { className: "bsky-note" },
        "Compose a single post or multi-post thread (up to 10 posts) with automatic link/hashtag/mention facets, optional quote post, reply/quote controls, link card, or 1 to 4 images.",
      ),
    );

    if (!Array.isArray(composerState.posts) || composerState.posts.length === 0) {
      composerState.posts = [""];
    }

    const dryRunPre = el("pre", { className: "bsky-pre", hidden: true });
    const publishBtn = el("button", { type: "button" }, "Publish");
    const dryRunBtn = el("button", { type: "button" }, "Dry run");
    const saveDraftBtn = el("button", { type: "button" }, composerState.activeDraftId ? "Update draft" : "Save draft");
    const addThreadBtn = el("button", { type: "button" }, "+ Add thread post");
    const clearBtn = el("button", {
      type: "button",
      onClick: () => {
        resetComposer();
        reload("Cleared composer.");
      },
    }, "Reset");

    const updateButtons = () => {
      const posts = composerState.posts || [""];
      const anyInvalid = posts.some((p) => {
        const len = graphemeLength(p);
        return len === 0 || len > MAX_GRAPHEMES;
      });
      const missingImages = composerState.embedType === "images" && composerState.images.length === 0;
      publishBtn.disabled = anyInvalid || missingImages;
      dryRunBtn.disabled = anyInvalid;
      saveDraftBtn.disabled = posts.every((p) => !String(p || "").trim());
      addThreadBtn.disabled = posts.length >= MAX_THREAD_POSTS;
      publishBtn.textContent = posts.length > 1 ? `Publish thread (${posts.length})` : "Publish custom post";
    };

    const threadListEl = el("div", { className: "bsky-col" });
    const renderThreadInputs = () => {
      threadListEl.replaceChildren();
      composerState.posts.forEach((postText, idx) => {
        const ta = el("textarea", {
          id: idx === 0 ? "bsky-custom-text" : undefined,
          className: "bsky-textarea",
          rows: idx === 0 ? 5 : 3,
          placeholder: idx === 0
            ? "Write custom post copy (links, #tags, @handle.bsky.social mentions)..."
            : `Thread post ${idx + 1}...`,
          value: postText,
        });
        ta.addEventListener("input", () => {
          composerState.posts[idx] = ta.value;
          updateButtons();
        });
        const countNode = el("span", { className: "bsky-count" });
        attachGraphemeCounter(ta, countNode, updateButtons);

        const row = el("div", { className: "bsky-row" }, countNode);
        if (composerState.posts.length > 1) {
          row.append(
            el("button", {
              type: "button",
              disabled: idx === 0,
              onClick: () => {
                [composerState.posts[idx - 1], composerState.posts[idx]] = [composerState.posts[idx], composerState.posts[idx - 1]];
                renderThreadInputs();
                updateButtons();
              },
            }, "Move up"),
          );
        }
        if (idx > 0) {
          row.append(
            el("button", {
              type: "button",
              onClick: () => {
                composerState.posts.splice(idx, 1);
                renderThreadInputs();
                updateButtons();
              },
            }, "Remove post"),
          );
        }

        const itemBox = el(
          "div",
          { className: composerState.posts.length > 1 ? "bsky-thread-item" : "bsky-col" },
          composerState.posts.length > 1 ? el("span", { className: "bsky-note" }, `Post ${idx + 1} of ${composerState.posts.length}`) : null,
          ta,
          row,
        );
        threadListEl.append(itemBox);
      });
    };
    renderThreadInputs();

    addThreadBtn.addEventListener("click", () => {
      if (composerState.posts.length >= MAX_THREAD_POSTS) return;
      composerState.posts.push("");
      renderThreadInputs();
      updateButtons();
    });

    const quoteInput = el("input", {
      className: "bsky-input",
      type: "text",
      placeholder: "Optional quote post URL (https://bsky.app/profile/.../post/...) or at:// URI",
      value: composerState.quoteInput,
    });
    quoteInput.addEventListener("input", () => {
      composerState.quoteInput = quoteInput.value;
    });

    const disableQuotesInput = el("input", {
      type: "checkbox",
      checked: composerState.disableQuotes,
      onChange: () => {
        composerState.disableQuotes = disableQuotesInput.checked;
      },
    });
    const gateControls = el(
      "div",
      { className: "bsky-col" },
      el("label", {}, "Quote post (optional; combines with link card or images)", quoteInput),
      el(
        "div",
        { className: "bsky-row" },
        el("label", { className: "bsky-row" }, "Who can reply", makeThreadgateSelect(composerState.threadgate, (v) => { composerState.threadgate = v; })),
        el("label", { className: "bsky-row" }, disableQuotesInput, el("span", {}, "Disable quote posts")),
      ),
    );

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

    const essaySelect = el("select", { className: "bsky-input" }, el("option", { value: "" }, "Optional: prefill card from an essay or lab"));
    for (const item of catalog) {
      const opt = el("option", { value: item.href }, `[${item.kind || "essay"}] ${item.title} (${item.href})`);
      if (composerState.essayPath === item.href) opt.selected = true;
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
      const match = catalog.find((e) => e.href === composerState.essayPath);
      const shown = safeImagePreview(thumbPreviewImg, composerState.thumbPreview, match?.ogThumbPath);
      thumbPreviewImg.hidden = !shown;
    };
    refreshThumbPreview();

    essaySelect.addEventListener("change", () => {
      const chosen = catalog.find((e) => e.href === essaySelect.value);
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
      el("label", {}, "Prefill essay or lab card", essaySelect),
      el("label", {}, "Link URL (https)", linkUrlInput),
      el("label", {}, "Card title", titleInput),
      el("label", {}, "Card description", descInput),
      el("div", { className: "bsky-row" }, el("label", {}, "Custom thumbnail (optional, < 976 KB)", thumbFileInput), clearThumbBtn),
      thumbPreviewImg,
    );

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
          form.set("text", composerState.posts[0] || "");
          form.set("threadPosts", JSON.stringify(composerState.posts));
          form.set("embedType", composerState.embedType);
          form.set("quote", composerState.quoteInput.trim());
          form.set("threadgate", composerState.threadgate);
          form.set("disableQuotes", composerState.disableQuotes ? "true" : "false");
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
              text: composerState.posts[0] || "",
              posts: [...composerState.posts],
              embed,
              quote: composerState.quoteInput.trim(),
              threadgate: composerState.threadgate,
              disableQuotes: composerState.disableQuotes,
              dryRun,
            },
          });
        }

        if (dryRun) {
          dryRunPre.hidden = false;
          dryRunPre.textContent = JSON.stringify(out, null, 2);
          setNote("Custom post dry run complete.");
        } else {
          const prevDraft = composerState.activeDraftId;
          resetComposer();
          if (prevDraft) {
            await requestJson(`/api/admin/bluesky/drafts?id=${encodeURIComponent(prevDraft)}`, { method: "DELETE" }).catch(() => {});
          }
          await reload(`Published post (${out.entry?.atUri || "done"}).`);
        }
      } catch (err) {
        setNote(`Custom post failed: ${err.message}`, true);
      } finally {
        updateButtons();
      }
    };

    saveDraftBtn.addEventListener("click", async () => {
      saveDraftBtn.disabled = true;
      try {
        const res = await requestJson("/api/admin/bluesky/drafts", {
          method: "POST",
          body: {
            id: composerState.activeDraftId || undefined,
            data: {
              posts: [...composerState.posts],
              embedType: composerState.embedType,
              essayPath: composerState.essayPath,
              linkUrl: composerState.linkUrl,
              title: composerState.title,
              description: composerState.description,
              quoteInput: composerState.quoteInput,
              threadgate: composerState.threadgate,
              disableQuotes: composerState.disableQuotes,
            },
          },
        });
        composerState.activeDraftId = res.draft?.id || null;
        await reload(`Saved draft "${res.draft?.title || "Untitled"}".`);
      } catch (err) {
        setNote(`Draft save failed: ${err.message}`, true);
        updateButtons();
      }
    });

    publishBtn.addEventListener("click", () => submitCustom(false));
    dryRunBtn.addEventListener("click", () => submitCustom(true));
    updateButtons();

    const draftsBox = el("details", { className: "bsky-details", open: drafts.length > 0 });
    draftsBox.append(el("summary", {}, `Saved drafts (${drafts.length})`));
    if (!drafts.length) {
      draftsBox.append(el("p", { className: "bsky-note" }, "No saved drafts yet."));
    } else {
      const draftList = el("ol", { className: "mod-list" });
      for (const d of drafts) {
        const loadBtn = el("button", {
          type: "button",
          onClick: () => {
            const payload = d.data || {};
            composerState = {
              posts: Array.isArray(payload.posts) && payload.posts.length ? [...payload.posts] : [""],
              embedType: payload.embedType || "none",
              essayPath: payload.essayPath || "",
              linkUrl: payload.linkUrl || "",
              title: payload.title || "",
              description: payload.description || "",
              quoteInput: payload.quoteInput || "",
              threadgate: payload.threadgate || "everyone",
              disableQuotes: Boolean(payload.disableQuotes),
              activeDraftId: d.id,
              thumbFile: null,
              thumbPreview: null,
              images: [],
            };
            reload(`Loaded draft "${d.title}".`);
          },
        }, "Load");
        const delDraftBtn = el("button", {
          type: "button",
          onClick: async () => {
            delDraftBtn.disabled = true;
            try {
              await requestJson(`/api/admin/bluesky/drafts?id=${encodeURIComponent(d.id)}`, { method: "DELETE" });
              if (composerState.activeDraftId === d.id) composerState.activeDraftId = null;
              await reload(`Deleted draft "${d.title}".`);
            } catch (err) {
              setNote(`Draft delete failed: ${err.message}`, true);
              delDraftBtn.disabled = false;
            }
          },
        }, "Delete");
        draftList.append(
          el(
            "li",
            { className: "mod-item" },
            el("p", { className: "mod-meta" }, el("strong", {}, d.title), el("span", {}, formatDateTime(d.updatedAt))),
            el("div", { className: "mod-actions" }, loadBtn, delDraftBtn),
          ),
        );
      }
      draftsBox.append(draftList);
    }

    section.append(
      threadListEl,
      el("div", { className: "mod-actions" }, addThreadBtn),
      gateControls,
      modeGroup,
      externalBox,
      imagesBox,
      el("div", { className: "mod-actions" }, publishBtn, dryRunBtn, saveDraftBtn, clearBtn),
      dryRunPre,
      draftsBox,
    );
    return section;
  }

  function renderHistoryAndCatalog(data, reload) {
    const history = Array.isArray(data.history) ? data.history : [];
    const catalog = Array.isArray(data.catalog) ? data.catalog : Array.isArray(data.essays) ? data.essays : [];
    const section = el("section", { className: "bsky-section" });
    section.append(el("h2", {}, `Recent history (${history.length})`));

    if (!history.length) {
      section.append(el("p", { className: "bsky-note" }, "No Bluesky posts or skipped items recorded yet."));
    } else {
      const list = el("ol", { className: "mod-list" });
      for (const row of history) {
        const li = el("li", { className: "mod-item" });
        const linkNode = row.kind === "essay" || row.kind === "lab"
          ? internalLink(row.href, row.title || row.href)
          : el("strong", {}, row.title || row.href);
        const viewNode = row.web_url && row.status !== "deleted" ? extLink(row.web_url, "View on Bluesky") : null;
        const threadNote = Array.isArray(row.meta?.threadUris) && row.meta.threadUris.length > 1
          ? `${row.meta.threadUris.length}-post thread`
          : null;
        const meta = el(
          "p",
          { className: "mod-meta" },
          el("span", { className: "bsky-badge" }, row.kind || "essay"),
          linkNode,
          el("span", {}, `${row.status}${row.embed_kind && row.embed_kind !== "none" ? ` (${row.embed_kind})` : ""}`),
          threadNote ? el("span", {}, threadNote) : null,
          el("span", {}, formatDateTime(row.posted_at || row.updated_at)),
          viewNode,
        );
        li.append(meta);
        if (row.post_text) li.append(el("p", {}, row.post_text));
        if (row.error) li.append(el("p", { className: "bsky-error" }, row.error));

        const actions = el("div", { className: "mod-actions" });
        if ((row.kind === "essay" || row.kind === "lab") && (row.status === "skipped" || row.status === "deleted")) {
          const unskipBtn = el("button", {
            type: "button",
            onClick: async () => {
              const cleanHref = safePostPath(row.href);
              if (!cleanHref) {
                setNote("Invalid path.", true);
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
          actions.append(unskipBtn);
        }
        if (row.at_uri && (row.status === "posted" || row.status === "posting")) {
          const delBtn = el("button", {
            type: "button",
            onClick: async () => {
              if (!window.confirm(`Delete this post from Bluesky (${row.at_uri})?`)) return;
              delBtn.disabled = true;
              try {
                await requestJson("/api/admin/bluesky/delete", {
                  method: "POST",
                  body: { target: row.href },
                });
                await reload(`Deleted post ${row.href} from Bluesky.`);
              } catch (err) {
                setNote(`Delete failed: ${err.message}`, true);
                delBtn.disabled = false;
              }
            },
          }, "Delete from Bluesky");
          actions.append(delBtn);
        }
        if (actions.childNodes.length) li.append(actions);
        list.append(li);
      }
      section.append(list);
    }

    const catalogDetails = el("details", { className: "bsky-details" });
    catalogDetails.append(el("summary", {}, `All deployed essays and labs (${catalog.length})`));
    const catalogList = el("ol", { className: "mod-list" });
    for (const item of catalog) {
      const li = el("li", { className: "mod-item" });
      const meta = el(
        "p",
        { className: "mod-meta" },
        el("span", { className: "bsky-badge" }, item.kind || "essay"),
        internalLink(item.href, item.title || item.href),
        el("span", {}, item.status),
        item.standardDocUri ? el("span", {}, "Standard.site synced") : null,
        item.webUrl ? extLink(item.webUrl, "View on Bluesky") : null,
      );
      const actions = el("div", { className: "mod-actions" });
      if (item.status === "skipped" || item.status === "seeded" || item.status === "deleted") {
        actions.append(
          el("button", {
            type: "button",
            onClick: async () => {
              const cleanHref = safePostPath(item.href);
              if (!cleanHref) {
                setNote("Invalid path.", true);
                return;
              }
              try {
                await requestJson("/api/admin/bluesky/skip", {
                  method: "POST",
                  body: { href: safePostPath(item.href), skipped: false },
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
            composerState.essayPath = item.href;
            composerState.linkUrl = item.url || "";
            composerState.title = item.title || "";
            if (!composerState.posts[0]?.trim()) {
              composerState.posts[0] = `${item.title}\n\n${item.url}`;
            }
            reload(`Prefilled composer from ${item.href}.`);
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
    details.append(el("summary", {}, "Identity, Self-Hosted Micro-PDS, Standard.site & ATProto OAuth Settings"));

    // A. Self-Hosted Micro-PDS + Standard.site
    const pdsSub = el("div", { className: "bsky-section" });
    pdsSub.append(el("h3", {}, "Self-hosted did:web Micro-PDS & Standard.site (ATPROTO_PDS)"));
    if (!pdsData?.ok && !data.selfHosted?.available) {
      pdsSub.append(
        el("p", { className: "bsky-note" }, data.selfHosted?.error || "ATPROTO_PDS Durable Object binding is not configured on this environment."),
      );
    } else {
      const ident = pdsData?.identity || data.selfHosted || {};
      const profile = pdsData?.profile || {};
      const stdDocs = data.standardDocs || {};
      const statsGrid = el(
        "div",
        { className: "bsky-grid" },
        buildStat("DID", ident.did || "-"),
        buildStat("Handle", ident.handle || "-"),
        buildStat("Records / Posts / Blobs", `${ident.recordsCount ?? 0} / ${ident.postsCount ?? 0} / ${ident.blobsCount ?? 0}`),
        buildStat("Standard.site documents", `${stdDocs.syncedCount ?? 0} / ${stdDocs.totalCount ?? 0} (PDS: ${ident.standardDocsCount ?? 0})`),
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
        internalLink("/.well-known/site.standard.publication", "site.standard.publication"),
        internalLink("/xrpc/_health", "xrpc/_health"),
      );
      pdsSub.append(statsGrid, wellKnownLinks);
      if (stdDocs.publicationUri || ident.publicationUri) {
        pdsSub.append(el("p", { className: "bsky-note" }, `Publication AT-URI: ${stdDocs.publicationUri || ident.publicationUri}`));
      }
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

      const syncDocsBtn = el("button", {
        type: "button",
        onClick: async () => {
          syncDocsBtn.disabled = true;
          try {
            const res = await requestJson("/api/admin/bluesky/sync-docs", { method: "POST", body: {} });
            await reload(`Standard.site synced ${res.syncedCount} document(s), skipped ${res.skippedCount} unchanged (${res.totalCount} total).`);
          } catch (err) {
            setNote(`Standard.site sync failed: ${err.message}`, true);
            syncDocsBtn.disabled = false;
          }
        },
      }, "Sync essays & labs to Standard.site");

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
            syncDocsBtn,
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
    const stdDocs = data.standardDocs || {};
    section.append(
      el(
        "div",
        { className: "bsky-grid" },
        buildStat("Active mode", data.modeLabel || "Unconfigured"),
        buildStat("Handle / DID", [data.handle, data.did].filter(Boolean).join(" / ") || "-"),
        buildStat("PDS", data.pds || "-"),
        buildStat("Standard.site docs", `${stdDocs.syncedCount ?? 0} / ${stdDocs.totalCount ?? 0}`),
        buildStat("Counts (ready / posted / seeded / skipped / failed)", `${counts.ready ?? 0} / ${counts.posted ?? 0} / ${counts.seeded ?? 0} / ${counts.skipped ?? 0} / ${counts.failed ?? 0}`),
      ),
    );

    const seedBtn = el("button", {
      type: "button",
      onClick: async () => {
        seedBtn.disabled = true;
        try {
          const res = await requestJson("/api/admin/bluesky/seed", { method: "POST", body: {} });
          await reload(`Seeded ${res.seededCount} existing items (${res.totalItems ?? res.totalEssays} total).`);
        } catch (err) {
          setNote(`Seed failed: ${err.message}`, true);
          seedBtn.disabled = false;
        }
      },
    }, "Seed existing essays & labs");

    const refreshBtn = el("button", {
      type: "button",
      onClick: () => reload("Refreshed Bluesky status."),
    }, "Refresh");

    const actions = el("div", { className: "mod-actions" }, seedBtn, refreshBtn);
    if (data.selfHosted?.available) {
      const syncBtn = el("button", {
        type: "button",
        onClick: async () => {
          syncBtn.disabled = true;
          try {
            const res = await requestJson("/api/admin/bluesky/sync-docs", { method: "POST", body: {} });
            await reload(`Standard.site synced ${res.syncedCount}, skipped ${res.skippedCount} unchanged (${res.totalCount} total).`);
          } catch (err) {
            setNote(`Standard.site sync failed: ${err.message}`, true);
            syncBtn.disabled = false;
          }
        },
      }, "Sync Standard.site docs");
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
      actions.append(syncBtn, crawlBtn);
    }

    section.append(actions);
    return section;
  }

  // Collapsible wrapper that keeps its open state across reloads.
  function collapsible(key, title, content, defaultOpen = false) {
    const open = openPanels.has(key) || (defaultOpen && !closedPanels.has(key));
    const details = el("details", { className: "bsky-details", open });
    details.addEventListener("toggle", () => {
      if (details.open) {
        openPanels.add(key);
        closedPanels.delete(key);
      } else {
        openPanels.delete(key);
        closedPanels.add(key);
      }
    });
    details.append(el("summary", {}, title), content);
    return details;
  }

  function renderBackfillCard(backfill, reload) {
    const card = el("div", { className: "bsky-card" });
    if (!backfill) {
      card.append(el("h3", {}, "Older essays"), el("p", { className: "bsky-note" }, "Back-catalog status is unavailable."));
      return card;
    }
    const remaining = Number(backfill.remaining || 0);
    card.append(el("h3", {}, "Older essays"));
    if (!remaining) {
      card.append(el("p", {}, `All ${backfill.totalEssays} essays are on Bluesky.`));
      return card;
    }
    card.append(
      el(
        "p",
        {},
        `${remaining} of ${backfill.totalEssays} essays are not on Bluesky yet. Posting them keeps each essay's original publish date, so they fill in the account's history and do not appear as new posts at the top of followers' timelines.`,
      ),
    );
    if (Array.isArray(backfill.nextUp) && backfill.nextUp.length) {
      card.append(
        el("p", { className: "bsky-note" }, "Oldest first, starting with:"),
        el("ul", { className: "bsky-compact-list" }, backfill.nextUp.map((e) => el("li", {}, `${String(e.date || "").slice(0, 10)} · ${e.title}`))),
      );
    }
    const progress = el("p", { className: "bsky-note", role: "status" });
    if (backfill.running) {
      const stopBtn = el("button", { type: "button" }, "Stop");
      stopBtn.addEventListener("click", async () => {
        stopBtn.disabled = true;
        try {
          await requestJson("/api/admin/bluesky/backfill", { method: "POST", body: { stop: true } });
          await reload("Stopped posting older essays.");
        } catch (err) {
          setNote(`Could not stop: ${err.message}`, true);
          stopBtn.disabled = false;
        }
      });
      card.append(
        el("p", {}, "In progress: the server posts 3 every 15 minutes. You can close this page."),
        el("div", { className: "mod-actions bsky-actions" }, stopBtn),
      );
      return card;
    }
    const runBtn = el("button", { type: "button", className: "bsky-primary" }, `Post ${remaining} older essays`);
    runBtn.addEventListener("click", async () => {
      if (!window.confirm(`Post ${remaining} older essays to @aifoc.us with their original dates? If you close this page, the server posts the rest, 3 every 15 minutes.`)) return;
      runBtn.disabled = true;
      let done = 0;
      try {
        for (;;) {
          const res = await requestJson("/api/admin/bluesky/backfill", { method: "POST", body: {} });
          done += res.posted?.length || 0;
          progress.textContent = `Posted ${done} of ${remaining}...`;
          // The server posts the rest if this page is closed.
          if (!res.posted?.length || !res.remaining) break;
        }
        await reload(`Posted ${done} older essays to Bluesky.`);
      } catch (err) {
        const failed = err.payload?.failed?.[0];
        await reload(`Stopped after ${done + (err.payload?.posted?.length || 0)} posts: ${failed ? `${failed.href}: ${failed.error}` : err.message}`);
      }
    });
    card.append(el("div", { className: "mod-actions bsky-actions" }, runBtn), progress);
    return card;
  }

  function renderAutopostCard(autopost, reload) {
    const enabled = autopost?.enabled !== false;
    const btn = el("button", { type: "button" }, enabled ? "Turn auto-post off" : "Turn auto-post on");
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await requestJson("/api/admin/bluesky/autopost", { method: "POST", body: { enabled: !enabled } });
        await reload(`Auto-post is ${enabled ? "off" : "on"}.`);
      } catch (err) {
        setNote(`Could not change auto-post: ${err.message}`, true);
        btn.disabled = false;
      }
    });
    return el(
      "div",
      { className: "bsky-card" },
      el("h3", {}, `Auto-post new essays: ${enabled ? "on" : "off"}`),
      el(
        "p",
        {},
        enabled
          ? "When a new essay is deployed you get an email with the draft post. It is posted an hour later unless you edit or stop it in the list below. Labs are never posted automatically."
          : "New essays are not posted automatically. They appear in the list below for you to post.",
      ),
      el("div", { className: "mod-actions bsky-actions" }, btn),
    );
  }

  function renderStatsCard(stats) {
    const items = (Array.isArray(stats?.items) ? stats.items : [])
      .map((i) => ({ ...i, total: i.likes + i.reposts + i.replies + i.quotes }));
    const card = el("div", { className: "bsky-card" }, el("h3", {}, "Likes and reposts"));
    if (!stats) {
      card.append(el("p", { className: "bsky-note" }, "Counts are unavailable."));
      return card;
    }
    if (!items.length) {
      card.append(el("p", {}, "No counts yet. They are read every 15 minutes."));
      return card;
    }
    const sum = (key) => items.reduce((n, i) => n + i[key], 0);
    card.append(
      el("p", {}, `${sum("likes")} likes, ${sum("reposts")} reposts, ${sum("replies")} replies and ${sum("quotes")} quotes across ${items.length} posts.`),
    );
    const row = (i) => {
      const parts = [["likes", "like"], ["reposts", "repost"], ["replies", "reply"], ["quotes", "quote"]]
        .filter(([key]) => i[key])
        .map(([key, one]) => `${i[key]} ${i[key] === 1 ? one : key}`);
      return el(
        "li",
        {},
        i.kind === "lab" ? el("span", { className: "bsky-badge" }, "lab") : null,
        extLink(i.web_url, i.title),
        el("span", { className: "bsky-note" }, ` ${parts.join(", ")}`),
      );
    };
    const active = items.filter((i) => i.total);
    if (active.length) card.append(el("ol", { className: "bsky-compact-list" }, active.slice(0, 5).map(row)));
    if (active.length > 5) {
      card.append(collapsible("stats", `All ${active.length} posts with a response`, el("ol", { className: "bsky-compact-list" }, active.map(row))));
    }
    card.append(el("p", { className: "bsky-note" }, `Updated ${formatLocalTime(Math.max(...items.map((i) => i.updated_at)))}. Counts cover the @aifoc.us posts only.`));
    return card;
  }

  function renderResponsesCard(responses, reload) {
    const card = el("div", { className: "bsky-card" });
    const pending = Array.isArray(responses?.pending) ? responses.pending : [];
    const people = Array.isArray(responses?.people) ? responses.people : [];
    card.append(el("h3", {}, `Bluesky replies to review (${pending.length})`));
    if (responses?.schemaMissing) {
      card.append(el("p", { className: "bsky-note" }, "Reply review needs D1 migration 0015_bluesky_responses.sql."));
      return card;
    }
    card.append(
      el(
        "p",
        { className: "bsky-note" },
        "Replies, quote posts and mentions from people you have not allowed wait here before they show on the page. Allow a person to show everything they post from now on.",
      ),
    );

    const act = async (button, body, message) => {
      button.disabled = true;
      try {
        await requestJson("/api/admin/bluesky/responses", { method: "POST", body });
        await reload(message);
      } catch (err) {
        setNote(`Action failed: ${err.message}`, true);
        button.disabled = false;
      }
    };

    if (pending.length) {
      const list = el("ol", { className: "mod-list" });
      for (const r of pending) {
        const who = r.author_name ? `${r.author_name} (@${r.author_handle || r.author_did})` : `@${r.author_handle || r.author_did}`;
        const kindLabel = r.kind === "quote" ? "quoted" : r.kind === "mention" ? "shared" : "replied on";
        const person = { did: r.author_did, handle: r.author_handle || null, displayName: r.author_name || null };
        const showBtn = el("button", { type: "button", className: "bsky-primary" }, "Show");
        const allowBtn = el("button", { type: "button" }, "Always show this person");
        const hideBtn = el("button", { type: "button" }, "Hide");
        const blockBtn = el("button", { type: "button" }, "Block person");
        showBtn.addEventListener("click", () => act(showBtn, { uri: r.uri, status: "approved" }, "Reply shown."));
        hideBtn.addEventListener("click", () => act(hideBtn, { uri: r.uri, status: "hidden" }, "Reply hidden."));
        allowBtn.addEventListener("click", () => act(allowBtn, { ...person, person: "trusted" }, `${who} is allowed.`));
        blockBtn.addEventListener("click", () => {
          if (window.confirm(`Block ${who}? Nothing they post will show on the site.`)) {
            act(blockBtn, { ...person, person: "blocked" }, `${who} is blocked.`);
          }
        });
        list.append(
          el(
            "li",
            { className: "mod-item" },
            el("p", { className: "mod-meta" }, el("strong", {}, who), el("span", {}, kindLabel), internalLink(r.post, r.post), r.web_url ? extLink(r.web_url, "View on Bluesky") : null),
            el("p", {}, r.text || "(no text)"),
            el("div", { className: "mod-actions bsky-actions" }, showBtn, allowBtn, hideBtn, blockBtn),
          ),
        );
      }
      card.append(list);
    } else {
      card.append(el("p", {}, "Nothing waiting."));
    }

    if (people.length) {
      const peopleList = el("ul", { className: "mod-list" });
      for (const p of people) {
        const label = p.display_name ? `${p.display_name} (@${p.handle || p.did})` : `@${p.handle || p.did}`;
        const removeBtn = el("button", { type: "button" }, "Remove");
        removeBtn.addEventListener("click", () => act(removeBtn, { did: p.did, person: null }, `${label} removed.`));
        peopleList.append(el("li", { className: "mod-item bsky-row" }, el("span", { className: "bsky-badge" }, p.status), el("span", {}, label), removeBtn));
      }
      card.append(collapsible("people", `Allowed and blocked people (${people.length})`, peopleList));
    }
    return card;
  }

  async function load(noteOverride) {
    const [data, backfill, autopost, responses, stats] = await Promise.all([
      requestJson("/api/admin/bluesky"),
      requestJson("/api/admin/bluesky/backfill").catch(() => null),
      requestJson("/api/admin/bluesky/autopost").catch(() => null),
      requestJson("/api/admin/bluesky/responses").catch(() => null),
      requestJson("/api/admin/bluesky/stats").catch(() => null),
    ]);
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
    const feedback = el("p", { id: "bsky-feedback", className: "bsky-note bsky-feedback", role: "status" }, lastActionNote);
    container.replaceChildren(
      feedback,
      el(
        "section",
        { className: "bsky-section bsky-cards" },
        renderResponsesCard(responses, reload),
        renderBackfillCard(backfill, reload),
        renderAutopostCard(autopost, reload),
        renderStatsCard(stats),
      ),
      renderReadySection(data, reload),
      collapsible("composer", "Write a custom post", renderComposerSection(data, reload)),
      collapsible("history", "Posted history and all essays and labs", renderHistoryAndCatalog(data, reload)),
      collapsible("account", "Account status and tools", renderSummarySection(data, reload)),
      renderSettingsSection(data, pdsData, reload),
    );
  }

  return { load };
}
