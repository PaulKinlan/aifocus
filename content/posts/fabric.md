---
title: What if source control was built into the app?
seotitle: ""
slug: fabric
description: "What if source control was built into the app, and every piece of software was a harness and a model? Thoughts on Steve Krouse's Fabric protocol, malleability, and who stays in control."
date: 2026-12-29T20:01:27.590Z
draft: true
authors:
  - paulkinlan
---
What if source control was built into the app? What if every app was just a harness and a model? And when software becomes malleable, who stays in control — the user or the developer?

I've been exploring [Extensible](/extensible-web-apps/) and [Malleable software](https://www.inkandswitch.com/essay/malleable-software/) for a while, and when I saw my pal [Steve Krouse](https://stevekrouse.com/fabric) working on [Fabric](https://fabric.stevekrouse.com/), I had to jump in. His blog lets you create and edit posts with agents collaborating right alongside him — and now mine can talk to his too. More importantly, his vision of an open, decentralized, forkable web feels critical right now:

[Steve's principles](https://stevekrouse.com/fabric#principles) describe a web that is:

> - **Smooth ramp from viewer to admin**. Permissions for viewing, editing etc.
> - **Contextual**. Make the site better right where you're using it. WYSIWYG.
> - **Version control**. Undo, branching, merging.
> - **Federated**. Fork onto your infra; send a PR.
> - **Sandboxed**. Apps are isolated.
> - **Vendor agnostic**. Run anywhere.
> - **Instant feedback**. 100ms deploys.
> - **Runtime malleability**. The runtime itself is malleable, like pi and bb.
> - **Cloud & web native**.
> - **Minimalist**. Humane amount of code, like Dynamicland & STEPS.

It reads like a natural extension of [SLICE](https://paul.kinlan.me/slice-the-web/). Steve describes Fabric as a protocol; I think it's also an ethos, the way [Progressive Web Apps](https://web.dev/progressive-web-apps/) gave a name to sites with a shared set of capabilities.

It's arriving at an awkward moment for open source. Maintainers are [closing repositories to pull requests](https://github.com/tldraw/tldraw/issues/7695) (like [tldraw](https://tldraw.dev/blog/stay-away-from-my-trash), [Ghostty tightening AI contributions](https://github.com/ghostty-org/ghostty/blob/main/AI_POLICY.md) alongside [Vouch](https://github.com/mitchellh/vouch), and [curl ending its bug bounty](https://daniel.haxx.se/blog/2026/01/26/the-end-of-the-curl-bug-bounty/) — to the point that [GitHub added settings to restrict pull requests](https://github.blog/changelog/2026-02-13-new-repository-settings-for-configuring-pull-request-access/)) because reviewing agent-generated PRs is exhausting. With agents making it trivial to change any code *and* maintainers closing direct contributions, we're edging back toward a pre-GitHub moment. The difference now is that software can be built to be forked and extended from its core — with source control built right into the app.

## Five experiments

Here are five projects touching different angles of Fabric and malleable software:

1. This blog supports Fabric — visit [aifoc.us/_fabric](https://aifoc.us/_fabric) to see how your agent can interact and pair with it. Malleability and authorization are orthogonal: on my blog I retain editorial control because it's my voice, while Git is built right in so you can fork it, run your own copy independently, or send PRs to suggest fixes and edits.

The next four explore what software looks like when built AI-first rather than retrofitting agents onto an existing app:

2. [Prompt in a Box](/my-chrome-extensions-are-just-prompts/) [[source](https://github.com/PaulKinlan/prompt-in-a-box)] — The browser is already somewhat malleable through extensions, yet building or tweaking one is still too hard for most people, which locks you into what the browser vendor or extension developer decides is good. Prompt in a Box makes it easy to reshape an extension yourself and export a standalone Chrome extension with your changes baked in. Browser extensions can't natively run Fabric today, but I think there's a lot of room to bring Fabric's principles into the extension ecosystem.

{{< figure src="/images/fabric/prompt-in-a-box-studio.png" alt="Screenshot of the Prompt in a Box Extension Studio: a prompt.md editor on the left showing a prompt for a tab-organizer extension, and a live preview of the extension popup on the right with a Sorting Hat Tab Organizer dashboard, Sort & Group Tabs Now and an undo panel." caption="Edit prompt.md on the left, see the extension's popup render on the right, then export it as a standalone Chrome extension." >}}

3. [extensibleweb.app](https://extensibleweb.app) [[post](/extensible-web-apps/), [source](https://github.com/PaulKinlan/ExtensibleWebApps)] — Sometimes you don't want to fork an app, re-host it, and move all your data just to change one piece of the UI or bridge two tools the developer never anticipated connecting. Extensible web apps let developers expose plugin points throughout an app so users can adapt it in place — rearranging panels, adding checks, or wiring systems together without leaving the app or taking on hosting.

{{< figure src="/images/fabric/extensibleweb-app.png" alt="Screenshot of extensibleweb.app: the homepage headed “Web apps that the people using them can change.”, with the Guided, Story, X-ray and Docs tabs, a chapter card saying the kernel is small and draws nothing, a learning notes box and a Customize button." caption="extensibleweb.app: an app the people using it can reshape, because the page is made of plugins." >}}

4. [fabric.builders](https://fabric.builders) — A deployment of the [Fabric starter kit](https://github.com/PaulKinlan/fabric-starter-kit) where you point an external agent at a blank site, fork the source, and merge changes straight back to the live app via pull requests.

{{< figure src="/images/fabric/fabric-builders.png" alt="Screenshot of fabric.builders: a blank page headed “This page is blank. Send your agent here to fill it.”, a box for what you want to make, and a panel titled “Give this to your agent” with a Copy button." caption="fabric.builders: the Fabric starter kit. You send your own agent to a blank site and it writes the app." >}}

5. [fabric.codes](https://fabric.codes) [[source](https://github.com/PaulKinlan/fabric-harness)] — Built around one question: What if every app in the future is just a harness and model? It takes `fabric.builders` one step further: you start with a blank slate and ask the on-site agent to build what you need.

{{< figure src="/images/fabric/fabric-codes.png" alt="Screenshot of fabric.codes: a single box headed “What do you want to make?” with the placeholder “A packing list I can share with friends”, a Make it button and a Change this page button." caption="fabric.codes: a blank page that asks what you want to make, then becomes that app, with an agent inside the page that keeps changing it." >}}

## Harness + model

I don't think `fabric.codes` is *the* final form of this idea, yet it has the pieces I want: Git built in, an agent built in, and Fabric so your agent can collaborate with mine. Right now it's tied to Cloudflare, though making the execution environment portable is very doable.

I don't want a single chat app (e.g., Claude) to become the only app I use. I want the tools I already use to have creation and modification built right into them. You can already see this in harnesses like [Pi](https://pi.dev/), [DSH](https://github.com/deepseek-ai/deepseek-harness), and [Antigravity](https://antigravity.google/) — and with [Pi-Roam](https://pi.dev/roam) I've built a 3D printer manager, a GitHub task tracker, and an SDLC agent fleet all in-session.

## Open questions

- **How malleable should software be — and who stays in control?** Malleability and authorization are orthogonal, yet every app still has to decide where the boundary sits between user control and developer (or author) control.
- **Fork-and-rehost vs. extend-in-place:** When does it make sense to fork an app onto your own infrastructure and move your data, versus customizing UI or bridging two tools inside the existing app?
- **One harness or many?** Will we live inside one general-purpose agent harness holding all our tools, or many specialised, app-centric harnesses like `fabric.codes`?
- **Can Fabric principles extend to browser extensions?** Extensions can't run Fabric natively today, yet the browser is already where most people interact with apps they didn't build.
- **What happens to inline discussions when the underlying page changes?** Even writing this draft raised it: when you revise a passage, reader notes anchored to it need to keep their thread intact while clearly noting the text moved or changed.