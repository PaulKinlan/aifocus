---
title: "What if source control was built into the app?"
seotitle: ""
slug: fabric
description: "Software development and the very concepts of open source are
  changing. Steve Krouse's Fabric protocol might help us get control of our apps
  and give you control of how you use other people's apps."
date: 2026-12-29T20:01:27.590Z
draft: true
authors:
  - paulkinlan
---
Agents have made it easier than ever to change any software, yet open source maintainers are [closing their repositories to pull requests](https://github.com/tldraw/tldraw/issues/7695) (like [tldraw](https://tldraw.dev/blog/stay-away-from-my-trash), [Ghostty tightening AI contributions](https://github.com/ghostty-org/ghostty/blob/main/AI_POLICY.md) alongside [Vouch](https://github.com/mitchellh/vouch), and [curl ending its bug bounty](https://daniel.haxx.se/blog/2026/01/26/the-end-of-the-curl-bug-bounty/), to the point that [GitHub added settings to restrict pull requests](https://github.blog/changelog/2026-02-13-new-repository-settings-for-configuring-pull-request-access/)) because they can't keep up, and it's easier to own and issue a prompt to fix an issue than manage the PR.

Two things are shifting at the same time. Open source is getting pushed back toward a pre-GitHub moment, where it's hard to contribute back directly, while the nature of software itself is changing because LLMs can reshape any code they can see. So why not have the software be extendable from its core? What if source control was built into the app, and what if every app in the future is just a harness and a model?

I've been spending time thinking about [Extensible](/extensible-web-apps/) and [Malleable software](https://www.inkandswitch.com/essay/malleable-software/), and when by chance I saw my pal [Steve Krouse](https://stevekrouse.com/fabric) was also thinking about it with his [Fabric](https://fabric.stevekrouse.com/) idea, I felt I had to jump in.

There are a couple of things I like about his idea: firstly, his blog has some really nice ways to create posts, edit them, and then have agents come in and collaborate with him on them... Now my agents can work with his site too. Secondly, and more importantly, his goal of a Malleable Software stack that is open, decentralized, and forkable is very close to my heart, having grown up on and around the Web, and is something that I think remains unique and critical for the future of the web.

[Steve has a dream](https://stevekrouse.com/fabric#principles) of the web that can be built upon, one that is:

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

I love it and it feels like a logical extension of [SLICE](https://paul.kinlan.me/slice-the-web/) (the web's core traits: Secure, Linkable, Indexable, Composable, and Ephemeral), coming at a time of massive change in the software industry. Steve describes it as a protocol; I think it's also an ethos. When we named [Progressive Web Apps](https://web.dev/progressive-web-apps/), giving the idea a name gave people a shared concept and ethos to build toward, even though naming a thing also takes on a heap of baggage and constraints. I think Fabric sits in a similar place: naming the principles matters more than freezing a single implementation.

With the protocol and the principles described by Steve, I had to experiment. I've built four things that trace how my thinking moved:

1. This blog supports Fabric [[self-hosted source](https://aifoc.us/_fabric/code)] - go to [aifoc.us/_fabric](https://aifoc.us/_fabric) to see the instructions your agent can use to work with my site, including how to pair your agent and suggest edits or pull requests.

2. [extensibleweb.app](https://extensibleweb.app) [[post](/extensible-web-apps/), [source](https://github.com/PaulKinlan/ExtensibleWebApps)] - One of Steve's principles is a smooth ramp, yet forking and re-hosting still puts a lot of burden on the person who wants to extend the software. I wanted to make it easy for people to tweak an app and keep going without having to think about forks, moving their data, or re-hosting just to change a small bit of UI or bridge two systems. Like a Chrome Extension lets you tweak the browser without redistributing it, Extensible Web Apps give you extension points throughout the app so you can adapt it in place, and I think that opens up Malleable software to far more people (especially if they are using an agent).

{{< figure src="/images/fabric/extensibleweb-app.png" alt="Screenshot of extensibleweb.app: the homepage headed “Web apps that the people using them can change.”, with the Guided, Story, X-ray and Docs tabs, a chapter card saying the kernel is small and draws nothing, a learning notes box and a Customize button." caption="extensibleweb.app: an app the people using it can reshape, because the page is made of plugins." >}}

3. [fabric.builders](https://fabric.builders) [[self-hosted source](https://fabric.builders/_fabric/try)] - Hosted Fabric. To get started with Fabric today you have to hold the entire set of Malleable software and Fabric principles in your head and design your product around them. I think that's much easier on net-new projects than existing ones, yet because LLMs don't have Fabric in their weights yet (I wrote about this as [the model gap](/please-mind-the-model-gap/)), you need a way to bootstrap a new project in its entirety. That's why I started with a [Fabric skill](https://github.com/PaulKinlan/fabric-starter-kit/blob/main/skills/fabric/SKILL.md) and the [Fabric starter kit](https://github.com/PaulKinlan/fabric-starter-kit), and then realized a hosted version would make it even easier to get going without setting up your own Cloudflare account. You point your agent at a blank site and it builds what you want, similar in feel to quick agent hosts like [here.now](https://here.now/), except instead of a one-off static page you get a live fork with Git history, pull requests, and ongoing agent collaboration built in.

{{< figure src="/images/fabric/fabric-builders.png" alt="Screenshot of fabric.builders: a blank page headed “This page is blank. Send your agent here to fill it.”, a box for what you want to make, and a panel titled “Give this to your agent” with a Copy button." caption="fabric.builders: hosted Fabric built from the starter kit. You send your own agent to a blank site and it writes the app." >}}

With fabric.builders we had the hosting and source control side of Fabric working, yet you still had to bring your own external agent to build or change anything. That brought me straight back to the other question I started with: what if every app in the future is just a harness and a model? If the hosting, version control, and the agent harness all live inside the app itself, the page doesn't need an external coding tool to evolve.

4. [fabric.codes](https://fabric.codes) [[self-hosted source](https://fabric.codes/_fabric/history)] - This is my answer to that question, taking fabric.builders one step further. You start with a blank slate where the harness, model, and Git all live inside the page, so you just ask the on-site agent to build what you need and keep changing it.

{{< figure src="/images/fabric/fabric-codes.png" alt="Screenshot of fabric.codes: a single box headed “What do you want to make?” with the placeholder “A packing list I can share with friends”, a Make it button and a Change this page button." caption="fabric.codes: a blank page that asks what you want to make, then becomes that app, with an agent inside the page that keeps changing it." >}}

So what if every new piece of software _is_ just a model and a harness fabric wrapped around it? I think this is _the_ way that much of software will develop in the future (although I expect it won't be sold that way - who the heck knows what Malleable Software is or why they even need it?).

While I think this idea (harness + model) will be the future of software, I am not sure that [fabric.codes](https://fabric.codes) is _the_ instantiation of this concept, although I'm pretty excited about this site as it stands - it is Malleable and extensible software to the core. It has Git built in (think your App has GitHub built into its stack); an agent built in so you can extend it or even completely change it; and it's built on Fabric so your agent can work with me and my agents and extend your software. Right now it's hosted and deeply integrated into Cloudflare, but it would be quite possible (with the help of an agent) to build a portable execution environment.

You take the minimal harness, fork it and extend it and then you have your app. Magic.

I don't want an LLM Agent app (e.g., Claude) to be the only app that I ever use (it could very well get that way for many people); instead, I want the tools I use to be able to do similar things with creation and manipulation that Claude does, just built right into them.

You can start to see this in other harnesses like [Pi](https://pi.dev/), [DSH](https://github.com/deepseek-ai/deepseek-harness) and [Antigravity](https://antigravity.google/). They all have an extensible plugin layer that is extendable in-session and it turns out to be incredibly powerful and super convenient. If you look at [Pi Roam](https://pi.dev/roam), you can see extensibility and the malleability of their platform at work (I've built a 3D printer manager, a GitHub task tracker and an SDLC fleet of agents to manage all of my projects).

This post leaves me with a lot more questions than I had before I went into this, and they're turning into the next set of experiments in [the labs](/labs/) (you can follow the work there and in [the malleable software labs](/labs/malleable-software/)):

- How malleable should software be, and where does control sit between the user and the developer?
  - Malleability and ownership are separate things. I own my instance of the software and it's up to me what gets presented through it (some might call it taste), while Git is built in so if you don't like my rules or ideas it's as easy as possible to fork and start your own.
  - Designing a tiny core takes restraint from the original author (I really grokked this after seeing how the Pi team and the DeepSeek folks work), which makes malleability hard to back-port into existing web apps.
- How do we smooth out the ramp between tweaking a page and self-hosting a fork?
  - Sometimes you don't want to move your data just to change a bit of UI or bridge two systems, which is what [extensibleweb.app](https://extensibleweb.app), the [fabric x extensible web apps hybrid lab](/labs/malleable-software/fabric-ewa-runtime/), and the new [Smooth-Ramp Bridge Lab](/labs/malleable-software/fabric-smooth-ramp-lab/) explore (running an isolated client plugin first, then graduating that exact plugin and SHA-256-verified data snapshot into a hosted fork).
  - Once you do fork an app that hosts its own code, how do we make it effortless to host so people don't hit the same deployment wall?
  - Cloud portability is hard (looking at the slanging matches between Vercel and Cloudflare, clean portability between services feels unlikely), though having access to the source and a good LLM to translate architectures between systems might be enough. In the [Portable Harness Lab](/labs/malleable-software/fabric-portable-harness-lab/), DeepSeek translated a small Cloudflare Worker app into both Node.js and Deno purely from `/_fabric/source/live` with 0 Cloudflare leaks and 6/6 route parity.
- Where does malleable software actually live: one everything-harness, or many app-centric harnesses like [fabric.codes](https://fabric.codes)?
  - This is the big meta question about the future of the browser and the web.
  - I want more sites and experiences crafted by people with far more skill and experience than me defining new ways of working, yet the allure of an everything app is strong.
- How do we build a completely malleable browser, and bring Fabric's principles into browser extensions?
  - The browser is already partly malleable through extensions, it's just too hard for most people to build or change them, so you get locked into what the browser vendor or extension developer decided is good.
  - An early experiment here is [Prompt in a Box](/my-chrome-extensions-are-just-prompts/) [[source](https://github.com/PaulKinlan/prompt-in-a-box)], a Chrome Extension that extends itself from a prompt and exports a new standalone extension (Steve called it Tampermonkey for the age of vibe coding, which I like). I've also started the [Malleable Extension Studio](/labs/malleable-software/malleable-extension-studio/) to test Fabric-discoverable MV3 extensions with permission diffing, prompt editing, and `.zip` export right in the browser.
    {{< figure src="/images/fabric/prompt-in-a-box-studio.png" alt="Screenshot of the Prompt in a Box Extension Studio: a prompt.md editor on the left showing a prompt for a tab-organizer extension, and a live preview of the extension popup on the right with a Sorting Hat Tab Organizer dashboard, Sort & Group Tabs Now and an undo panel." caption="Edit prompt.md on the left, see the extension's popup render on the right, then export it as a standalone Chrome extension." >}}

Coming back to the question in the title: what if source control was built into the app, and what if every app in the future is just a harness and a model? I think this might be one of the defining pieces of the future of OSS. We now have the tools to manage a lot of what GitHub built up (hosting and community), to maintain and grow open source, and to make it easier than ever for people to contribute to a read/write web (with their agents). We just need to build our next set of software to include [Steve's Fabric principles](https://stevekrouse.com/fabric#principles). We have a chance now to move away from GitHub and bring collaboration directly into our projects and apps.
