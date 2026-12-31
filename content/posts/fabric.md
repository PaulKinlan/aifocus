---
title: what if source control was built into the app?
seotitle: ""
slug: fabric
description: "What if source control was built into the app? Exploring Steve Krouse's Fabric protocol, malleable software, and who stays in control when users and agents can change the apps they use."
date: 2026-12-29T20:01:27.590Z
draft: true
authors:
  - paulkinlan
---
What if source control was built into the app? What if every app in the future is just a harness and a model?

Readers of this site will know that I've been spending time thinking about [Extensible](/extensible-web-apps/) and [Malleable software](https://www.inkandswitch.com/essay/malleable-software/). When I saw my pal [Steve Krouse](https://stevekrouse.com/fabric) was also working on this with [Fabric](https://fabric.stevekrouse.com/), I felt I had to jump in. His blog has some really nice ways to create and edit posts with agents collaborating alongside him (now my agents can work with his site too), and his goal of an open, decentralized, forkable web feels critical right now.

[Steve has a dream](https://stevekrouse.com/fabric#principles) of a web that can be built upon, one that is:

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

I love it. It feels like a logical extension of [SLICE](https://paul.kinlan.me/slice-the-web/), and like [Progressive Web Apps](https://web.dev/progressive-web-apps/) it is as much an ethos as a protocol.

It is also arriving as open source is shifting under our feet. People are [closing their repositories to pull requests](https://github.com/tldraw/tldraw/issues/7695) (like [tldraw](https://tldraw.dev/blog/stay-away-from-my-trash), [Ghostty tightening AI contributions](https://github.com/ghostty-org/ghostty/blob/main/AI_POLICY.md) alongside [Vouch](https://github.com/mitchellh/vouch), and [curl ending its bug bounty](https://daniel.haxx.se/blog/2026/01/26/the-end-of-the-curl-bug-bounty/), to the point that [GitHub added settings to restrict pull requests](https://github.blog/changelog/2026-02-13-new-repository-settings-for-configuring-pull-request-access/)) because maintainers can't keep up, and it is often easier to issue a prompt than review a PR. With agents making it easy to change anything while maintainers close direct contributions, we risk drifting back to a pre-GitHub moment. The difference now is that software can be extendable from its core, with source control built right into the app.

With Steve's principles in mind, I built a few experiments that look at different angles of this:

1. This blog supports Fabric. Go to [aifoc.us/_fabric](https://aifoc.us/_fabric) to see how your agent can work and pair with my site. Malleability and authorization are orthogonal: on my blog I keep editorial control because it's my voice, while Git is built directly into the site so you can fork it and do your own thing independently, or send PRs to help fix issues and suggest changes.

It is easier to reason about agents in new software than to force them into an existing app, so the next four start fresh:

2. [Prompt in a Box](/my-chrome-extensions-are-just-prompts/) [[source](https://github.com/PaulKinlan/prompt-in-a-box)] - The browser is already relatively malleable via extensions, but building or changing one is still too hard for most people, which leaves you locked into whatever the browser vendor or extension developer decided is good. Prompt in a Box lets you describe what you want, reshape the extension yourself, and export a standalone Chrome extension with your changes baked in. Extensions can't do Fabric directly today, though I think we could bring more of those principles into the extension ecosystem.
  {{< figure src="/images/fabric/prompt-in-a-box-studio.png" alt="Screenshot of the Prompt in a Box Extension Studio: a prompt.md editor on the left showing a prompt for a tab-organizer extension, and a live preview of the extension popup on the right with a Sorting Hat Tab Organizer dashboard, Sort & Group Tabs Now and an undo panel." caption="Edit prompt.md on the left, see the extension's popup render on the right, then export it as a standalone Chrome extension." >}}

3. [extensibleweb.app](https://extensibleweb.app) [[post](/extensible-web-apps/), [source](https://github.com/PaulKinlan/ExtensibleWebApps)] - Forking and re-hosting isn't always what you want. Sometimes you don't want to move your data or run your own infrastructure just to tweak a small piece of UI, add a workflow, or bridge two systems the original developer never intended to connect. Extensible web apps expose plugin points throughout the app so users can adapt it in place.

{{< figure src="/images/fabric/extensibleweb-app.png" alt="Screenshot of extensibleweb.app: the homepage headed “Web apps that the people using them can change.”, with the Guided, Story, X-ray and Docs tabs, a chapter card saying the kernel is small and draws nothing, a learning notes box and a Customize button." caption="extensibleweb.app: an app the people using it can reshape, because the page is made of plugins." >}}

4. [fabric.builders](https://fabric.builders) - A deployment of the [Fabric starter kit](https://github.com/PaulKinlan/fabric-starter-kit) that lets you point an external agent at a blank site, fork the source, and merge pull requests straight back onto the live site.

{{< figure src="/images/fabric/fabric-builders.png" alt="Screenshot of fabric.builders: a blank page headed “This page is blank. Send your agent here to fill it.”, a box for what you want to make, and a panel titled “Give this to your agent” with a Copy button." caption="fabric.builders: the Fabric starter kit. You send your own agent to a blank site and it writes the app." >}}

5. [fabric.codes](https://fabric.codes) [[source](https://github.com/PaulKinlan/fabric-harness)] - I started with a question: What if every app in the future is just a harness and model? This takes fabric.builders one step further: you start with a blank slate and ask the on-site agent to build what you need.

{{< figure src="/images/fabric/fabric-codes.png" alt="Screenshot of fabric.codes: a single box headed “What do you want to make?” with the placeholder “A packing list I can share with friends”, a Make it button and a Change this page button." caption="fabric.codes: a blank page that asks what you want to make, then becomes that app, with an agent inside the page that keeps changing it." >}}

I don't think fabric.codes is _the_ final instantiation of this idea (and nobody is going to market it as "Malleable Software", who the heck knows what that is or why they need it?), yet it has the pieces that matter: Git built in, an agent built in so you can extend or completely change it, and Fabric so your agent can work with mine. Right now it is tied to Cloudflare, though building a portable execution environment is very doable. You take the minimal harness, fork it, extend it, and you have your app. Magic.

I don't want an LLM chat app (like Claude) to be the only app I ever use. I want the tools I already use to have that same ability to create and modify things built right into them. You can already see this in harnesses like [Pi](https://pi.dev/), [DSH](https://github.com/deepseek-ai/deepseek-harness), and [Antigravity](https://antigravity.google/). With [Pi-Roam](https://pi.dev/roam) I've built a 3D printer manager, a GitHub task tracker, and an SDLC fleet of agents in-session.

A few open questions I'm still chewing on:

- How malleable should software be, and where does control sit between the user and the developer (or author) even when malleability and authorization are separate?
- When should you fork and re-host an app onto your own infra, versus extending it in place without moving your data?
- Will we end up working inside one general-purpose harness where all our apps live, or across many specialised harnesses like fabric.codes?
- Can we bring Fabric's principles into browser extensions?
