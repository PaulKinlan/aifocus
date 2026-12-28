# aifoc.us Design System

Editorial light-first site with automatic dark mode via CSS `light-dark()` tokens. This document covers the shared tokens, spacing scale, UI primitives, and hard layout rules for non-article interactive and utility pages (`/account/`, `/ask/`, `/search/`, `/follow/`, reader controls, and future tools).

## Tokens

Defined in [main.css](themes/aifocustheme/assets/css/main.css) and [design-tokens.css](themes/aifocustheme/assets/css/design-tokens.css).

### Color & Scheme
- `--background`: page surface (`#fdfcf8` light / `#1c1a17` dark).
- `--bg-secondary`: raised surface for cards, code, and inputs (`#f0eee6` light / `#2a2723` dark).
- `--color`: primary text (`#000000` light / `#e8e4dc` dark).
- `--muted`: secondary text (`#6b6b6b` light / `#aaaaaa` dark).
- `--line`: decorative hairlines (`#8a8577` light / `#4d4841` dark).
- `--control-line`: form-control borders, ≥ 3:1 contrast (`#837e6d` light / `#9c9788` dark; enforced by `tests/control-contrast.test.mjs`).
- `--control-bg` / `--control-bg-hover`: button/chip fills.
- `--link`: action/link accent (`#1a4fd6` light / `#8ab4f8` dark).

**Scheme rule:** Never write `@media (prefers-color-scheme: dark)` inside templates or `ui.css` (enforced by `tests/theme-token-drift.test.mjs`). Always use semantic tokens.

### Typography
- Headings and essay prose: Georgia serif stack.
- Interactive controls, metadata, labels, and utility chrome: system sans-serif.
- Code, tokens, IDs, and agent prompts: `--font-mono`.

### Spacing Scale (4px base)
Defined in `design-tokens.css`:
- `--space-1`: `0.25rem` (4px)
- `--space-2`: `0.5rem` (8px)
- `--space-3`: `0.75rem` (12px)
- `--space-4`: `1rem` (16px)
- `--space-5`: `1.5rem` (24px)
- `--space-6`: `2rem` (32px)
- `--space-8`: `3rem` (48px)

## Shared UI Primitives (`css/ui.css`)

Loaded globally by `themes/aifocustheme/layouts/_partials/head/css.html`. Reuse these classes before writing any page-local `<style>`.

| Class | Role |
|---|---|
| `.ui-page` | Centered `46rem` column with vertical `--space-5` rhythm between sections. |
| `.ui-section` | Section with top divider and `--space-5` breathing room above. Add `.ui-section--plain` for the first section. |
| `.ui-stack-sm` / `.ui-stack` / `.ui-stack-lg` | Vertical flex stacks (`gap`: `--space-2` / `--space-3` / `--space-5`). |
| `.ui-cluster` | Wrapping horizontal flex row for buttons, chips, and inline action groups. |
| `.ui-form-row` | Wrapping horizontal form row where `input` flexes (`flex: 1 1 13rem; min-width: 0;`). |
| `.ui-card` | Surface panel (`--bg-secondary`, `1px solid var(--line)`, `--space-4` padding). Inputs/textareas inside automatically switch to `--background`. |
| `.ui-note` | **Block prose** in `--muted`. Use whenever a paragraph contains inline `<code>`, `<a>`, or `<strong>`. |
| `.ui-status` | Block status line with reserved `min-height: 1.45em` to prevent layout shift. |
| `.ui-meta` | **Horizontal flex row** for discrete chips, badges, dates, and compact buttons only. |
| `.ui-label` | Block form label (`font-weight: 600`). |
| `.ui-textarea-mono` | Full-width monospace textarea for prompts, tokens, and patches. |
| `.ui-list` | Clean stacked list with subtle horizontal dividers and internal `--space-2` gap. |
| `.ui-badge` | Pill status badge (`data-status="pending|rejected|spam"`). |
| `.ui-chip` / `.reader-signin-link` | Consistent `2.5rem` bordered button/link styling (`--control-line` boundary). |
| `.ui-filters` | Wrapping filter pill group with crisp `aria-pressed="true"` indicator. |
| `.ui-profile` / `.ui-avatar` | Account/author header row with `48px` circular avatar. |

## Hard Layout Rules

`tests/ui-layout-guard.test.mjs` checks rules 2 to 5. The raw `<div>` part of rule 1 is a review convention: no test checks it.

1. **Global reset awareness:** `main.css` uses `* { margin: 0; padding: 0; box-sizing: border-box; }`. Outside `<article>`, never drop siblings into a raw `<div>`; use `.ui-stack`, `.ui-cluster`, `.ui-form-row`, or `.ui-section`.
2. **Never put `display: flex` on prose:** A `<p>` containing prose mixed with inline `<code>`, `<a>`, or `<strong>` must use `.ui-note` (block flow), never `.ui-meta` / `.ui-cluster` / `.ui-form-row`. Flex turns inline nodes into separated columns with large gaps.
3. **Full-width textareas:** `main.css` sets `textarea { display: block; width: 100%; line-height: 1.5; resize: vertical; }`. Every `<textarea>` must have a programmatic label (`aria-label`, `aria-labelledby`, `<label for=...>`, or wrapping `<label>`).
4. **Respect `[hidden]`:** Any flex/grid container that toggles `hidden` relies on `[hidden] { display: none !important; }` in `ui.css` so author `display: flex` never overrides the HTML attribute.
5. **One global inline `<code>` rule:** `main.css` styles `:not(pre) > code` everywhere; `article :not(pre) > code` only layers Georgia's `font-size-adjust: 0.44`.
