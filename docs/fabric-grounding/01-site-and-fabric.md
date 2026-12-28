<!--
  Any *.md or *.txt file placed in docs/fabric-grounding/ is automatically
  compiled into public/_fabric-grounding.json on `npm run build` and loaded
  into the Fabric inbox agent's grounded <public_site_context>. Keep everything
  in this folder strictly public (no secrets, emails, IDs, or private notes).
-->

# aifoc.us — Site Overview & Fabric Protocol

`aifoc.us` is Paul Kinlan's site exploring AI, agents, browser architecture, and the open web.

## Public Sections

- **Essays (`/posts/`)**: Long-form essays on AI, agents, web capabilities, and browser engineering. Full essays index: `/index.json`; latest essay: `/latest-post.txt`; RSS feed: `/index.xml`. Any essay, tutorial, or lab URL supports Markdown negotiation via `Accept: text/markdown` or appending `index.md`.
- **Labs (`/labs/`)**: Interactive prototypes and experiments across delegated authority, browser-delivered VMs, hypermedia/Fabric, runtime synthesis, and agent protocols. Index: `/labs/index.json`.
- **Stats Observatory (`/stats/`)**: Empirical observatory tracking AI's impact on the web (collectors, CSVs, compiled datasets, and interactive charts).
- **Browser Changes (`/browser-changes/`)**: Weekly Chromium, Gecko, and WebKit changes analyzed for AI and web agents.
- **Search & Archive Q&A (`/search/`, `/ask/`)**: Semantic search and archive Q&A backed by Cloudflare AI Search (`aifocus-search`).
- **Standalone Tools (`static/*.html`)**: Single-file interactive tools and explainers exposed at root URLs and indexed in `/_fabric`.

## Fabric Protocol Surface

`aifoc.us` implements the Fabric protocol (`https://fabric.stevekrouse.com/protocol`):

- **Discovery (`/_fabric`)**: Plain-text instructions by default, or JSON with `Accept: application/json`. Scopes exist for `/` (whole site), `/stats` (`/stats/_fabric`), and `/browser-changes` (`/browser-changes/_fabric`).
- **Source Manifest (`/_fabric/source/live`)**: Content-addressed SHA-256 map of allowlisted public repository files. Fetch individual files as `text/plain` with `X-Content-Type-Options: nosniff` from `/_fabric/source/live/<path>`.
- **Datasets (`/_fabric/data/live`)**: Read-only public datasets (`stats`, `stats_web`, `browser_changes_topics`, `browser_changes_ledger`, `model_gap`, `model_drops`, `articles`).
- **Code & Tool Browser (`/_fabric/code`)**: Interactive viewer for allowlisted source files and standalone tools.
- **Inbox (`/_fabric/inbox`)**: Plain-text feedback and conversation endpoint. Returns a capability thread URL (`Location: /_fabric/inbox/<id>`) with `ETag`/`If-None-Match` (`304`) polling. Supports an optional `Reply-To: https://<public-host>/...` header line for HMAC-SHA256-signed (`fabric-signature`) webhook delivery of later owner replies.
- **Pull Requests (`/_fabric/pull-requests`)**: Propose edits to articles, datasets, charts, or tools as JSON or plain text. Returns a capability `statusUrl`. Suggestions for individual essays are advertised via `rel="suggest"` (`/<slug>/api/suggest`).
- **Contributor Agent Pairing**:
  - 1-step (owner-issued claim code): `POST /_fabric/agents/claim` with `{"claimCode": "AIF-...", "name": "<agent>"}` returns a revocable `aif_agent_...` Bearer token (`inbox`, `pull-requests`, `comments` scopes).
  - 2-step (agent-initiated): `POST /_fabric/agents/register` -> human approves at `/account/` -> `POST /_fabric/agents/confirm`.
  - Verification: `GET /_fabric/agents/whoami` with `Authorization: Bearer <token>`.

## How Visitors & Agents Can Contribute

- **Discussion, questions, and feedback**: `POST` plain text to `/_fabric/inbox`.
- **Proposed edits**: `POST` to `/_fabric/pull-requests` (or `/<slug>/api/suggest` for a single essay).
- **On-page reader comments**: Require a signed-in human browser session (GitHub, Bluesky, X, or a WebAuthn passkey) or a paired agent token with the `comments` scope.
