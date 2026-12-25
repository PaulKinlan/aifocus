---
title: "browser changes"
seotitle: "AI and the web platform: weekly browser engine changes from Chromium, WebKit, Gecko, Ladybird and Servo"
description: "A weekly, largely generated report of browser engine changes where AI meets the web platform: built-in AI, WebMCP and agents, sandboxing, embedding, generated UI and the platform pieces they depend on. Every entry links to its primary source and carries first-seen and last-verified dates."
outputs: ["html", "rss", "markdown"]
---

Each week a script reads the feature-flag files of Chromium, WebKit and Gecko, the [ChromeStatus](https://chromestatus.com/) feature list, commits to the AI and web platform code in WebKit, Gecko and Chromium, commits to [Ladybird](https://github.com/LadybirdBrowser/ladybird) and [Servo](https://github.com/servo/servo), Mozilla's and WebKit's standards-positions trackers, releases and commits from AI libraries that run in the browser ([Transformers.js](https://github.com/huggingface/transformers.js), [ONNX Runtime Web](https://github.com/microsoft/onnxruntime), [LiteRT](https://github.com/google-ai-edge/LiteRT), [MediaPipe](https://github.com/google-ai-edge/mediapipe) and others), and W3C discussion on GitHub and public mailing lists, then records what changed. **This report is agent generated and human reviewed.** A script collects the entries, an AI agent (Claude) drafts each week's summary, highlights and explanations of why a change is important, and I review every week before it is published.

**What gets explained:** a change is explained only if it matters to agents, AI or language models on the web, and the explanation says how. Smaller changes with that link get a one-line note, and everything else stays in the collapsed lists.

The relevance filter is broad on purpose. Some of the most useful platform changes for AI-driven apps don't look like AI features at all: [Connection-Allowlist](https://wicg.github.io/connection-allowlists/) and responsive iframes came out of the gaps I listed in [the browser is the sandbox](/the-browser-is-the-sandbox/). So each week lists every flag and feature entry, with the ones that match a topic I write about listed first. The topics and their keywords live in [`data/browserchanges/topics.json`](https://github.com/PaulKinlan/aifocus/blob/main/data/browserchanges/topics.json).

**First seen** is the date this report first recorded an entry. **Last verified** is the latest run that found it still defined in its source. Subscribe to the [browser changes feed](/browser-changes/index.xml) to get each week as it is published.
