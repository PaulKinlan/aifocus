// "Discussion on Bluesky" block shared by essay pages (reader.js) and lab
// pages (bluesky-labs.js): the post's replies, quote posts and other posts
// that link to the page, as returned by /api/reader/bluesky. The endpoint
// only returns responses from allow-listed people or ones approved in /admin/.
// Built with DOM APIs only; no markup strings.

import { safeHref, safeImgSrc, safePostPath } from "./safe-href.js";

export const renderWho = (person, fallback) => {
  const href = safeHref(person?.profileUrl);
  const wrap = document.createElement(href ? "a" : "span");
  wrap.className = "reader-who";
  if (href) {
    wrap.href = href;
    wrap.rel = "noopener noreferrer ugc";
  }
  const avatarSrc = safeImgSrc(person?.avatarUrl);
  if (avatarSrc) {
    const img = document.createElement("img");
    img.className = "reader-avatar";
    img.src = avatarSrc;
    img.alt = "";
    img.width = 24;
    img.height = 24;
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    wrap.append(img);
  }
  wrap.append(person?.name || person?.displayName || fallback);
  return wrap;
};

const renderBskyPostItem = (item, depth = 0) => {
  const li = document.createElement("li");
  li.className = "reader-item";
  if (item.text) {
    const p = document.createElement("p");
    p.textContent = item.text;
    li.append(p);
  }
  const meta = document.createElement("p");
  meta.className = "reader-meta";
  meta.append(renderWho(item.author || {}, "Bluesky user"));
  if (item.createdAt) {
    const d = new Date(item.createdAt);
    if (!Number.isNaN(d.getTime())) {
      const when = document.createElement("time");
      when.dateTime = d.toISOString();
      when.textContent = d.toLocaleDateString();
      meta.append(when);
    }
  }
  const stats = [];
  if (item.likeCount > 0) stats.push(`${item.likeCount} likes`);
  if (item.repostCount > 0) stats.push(`${item.repostCount} reposts`);
  if (stats.length) {
    meta.append(stats.join(" · "));
  }
  if (safeHref(item.webUrl)) {
    const link = document.createElement("a");
    link.href = safeHref(item.webUrl);
    link.target = "_blank";
    link.rel = "noopener noreferrer ugc";
    link.textContent = "View on Bluesky";
    meta.append(link);
  }
  li.append(meta);
  if (Array.isArray(item.replies) && item.replies.length) {
    const sub = document.createElement("ol");
    sub.className = "reader-list reader-replies";
    if (depth >= 2) sub.classList.add("reader-replies-flat");
    sub.append(...item.replies.map((r) => renderBskyPostItem(r, depth + 1)));
    li.append(sub);
  }
  return li;
};

export const renderBlueskyDiscussion = (box, data, { shareUrl = null } = {}) => {
  if (!box || !data) return;

  const replies = Array.isArray(data.replies) ? data.replies : [];
  const quotes = Array.isArray(data.quotes) ? data.quotes : [];
  const mentions = Array.isArray(data.mentions) ? data.mentions : [];
  const totals = data.totals || {};

  const heading = document.createElement("h3");
  heading.textContent = "Discussion on Bluesky";

  const summary = document.createElement("div");
  summary.className = "reader-bsky-summary";
  const rawCtaUrl = data.canonicalPost?.webUrl || shareUrl;
  if (safeHref(rawCtaUrl)) {
    const cta = document.createElement("a");
    cta.className = "reader-bsky-cta";
    cta.href = safeHref(rawCtaUrl);
    cta.target = "_blank";
    cta.rel = "noopener noreferrer";
    cta.textContent = data.canonicalPost?.webUrl ? "Discuss on Bluesky" : "Share on Bluesky";
    summary.append(cta);
  }

  const parts = [];
  if (totals.likes) parts.push(`${totals.likes} likes`);
  if (totals.reposts) parts.push(`${totals.reposts} reposts`);
  if (totals.replies) parts.push(`${totals.replies} replies`);
  if (totals.quotes) parts.push(`${totals.quotes} quotes`);
  if (totals.mentions) parts.push(`${totals.mentions} network mentions`);
  if (parts.length) {
    const statSpan = document.createElement("span");
    statSpan.className = "reader-bsky-stats";
    statSpan.textContent = parts.join(" · ");
    summary.append(statSpan);
  }

  if (data.standardDocument && safePostPath(data.standardDocument.recordPath)) {
    const recLink = document.createElement("a");
    recLink.className = "reader-bsky-stats";
    recLink.href = safePostPath(data.standardDocument.recordPath);
    recLink.target = "_blank";
    recLink.rel = "noopener noreferrer";
    recLink.textContent = "ATProto document record";
    summary.append(recLink);
  }
  if (data.standardDocument && safeHref(data.standardDocument.pdslsUrl)) {
    const pdsls = document.createElement("a");
    pdsls.className = "reader-bsky-stats";
    pdsls.href = safeHref(data.standardDocument.pdslsUrl);
    pdsls.target = "_blank";
    pdsls.rel = "noopener noreferrer";
    pdsls.textContent = "Inspect on pdsls.dev";
    summary.append(pdsls);
  }

  const children = [heading, summary];

  if (replies.length) {
    const list = document.createElement("ol");
    list.className = "reader-list";
    list.append(...replies.map((r) => renderBskyPostItem(r, 0)));
    children.push(list);
  }

  if (quotes.length) {
    const qHead = document.createElement("h4");
    qHead.className = "reader-bsky-sub";
    qHead.textContent = `Quote posts (${quotes.length})`;
    const qList = document.createElement("ol");
    qList.className = "reader-list";
    qList.append(...quotes.map((q) => renderBskyPostItem(q, 0)));
    children.push(qHead, qList);
  }

  if (mentions.length) {
    const mHead = document.createElement("h4");
    mHead.className = "reader-bsky-sub";
    mHead.textContent = `Also shared across Bluesky (${mentions.length})`;
    const mList = document.createElement("ol");
    mList.className = "reader-list";
    mList.append(...mentions.map((m) => renderBskyPostItem(m, 0)));
    children.push(mHead, mList);
  }

  box.replaceChildren(...children);
  box.hidden = false;
};

// Default share link: the Bluesky composer prefilled with the page URL.
export const shareIntentFor = (post) => {
  const pageUrl = new URL(post || "/", window.location.origin).href;
  return safeHref(`https://bsky.app/intent/compose?text=${encodeURIComponent(pageUrl)}`);
};

export const loadBlueskyDiscussion = async (box, post, { shareUrl = shareIntentFor(post) } = {}) => {
  if (!box || !post) return;
  try {
    const res = await fetch(`/api/reader/bluesky?post=${encodeURIComponent(post)}`, {
      headers: { Accept: "application/json" },
      credentials: "same-origin",
    });
    if (!res.ok) return;
    renderBlueskyDiscussion(box, await res.json(), { shareUrl });
  } catch {
    // Non-fatal: keep the Bluesky discussion hidden if the endpoint fails.
  }
};
