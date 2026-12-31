---
title: what if source control was built into the app?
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
Over the last year I've been watching software development changing at a pace that we've never seen. The very concepts that drive OSS (via GitHub) are being impacted by LLMs and people's agents. People are [closing their repositories to pull requests](https://github.com/tldraw/tldraw/issues/7695) (like [tldraw](https://tldraw.dev/blog/stay-away-from-my-trash), [Ghostty tightening AI contributions](https://github.com/ghostty-org/ghostty/blob/main/AI_POLICY.md) alongside [Vouch](https://github.com/mitchellh/vouch), and [curl ending its bug bounty](https://daniel.haxx.se/blog/2026/01/26/the-end-of-the-curl-bug-bounty/), to the point that [GitHub added settings to restrict pull requests](https://github.blog/changelog/2026-02-13-new-repository-settings-for-configuring-pull-request-access/)) because they can't keep up, and it's easier to own and issue a prompt to fix an issue than manage the PR.

One of the principles of OSS is that you should be able to edit, extend and have ownership over the software that you use. Prior to GitHub it was a lot harder to contribute back to OSS projects. Now with agents making it easy to change anything *and* OSS owners effectively stopping direct contributions, we might be getting back to a pre-GitHub moment. What's different now though is that our LLMs can do anything, so why not just have the software be extendable from its core? What if source control was built into the app?

Readers of this site will know that I've been spending time thinking about [Extensible](/extensible-web-apps/) and [Malleable software](https://www.inkandswitch.com/essay/malleable-software/), and when by chance I saw my pal [Steve Krouse](https://stevekrouse.com/fabric) was also thinking about it with his [Fabric](https://fabric.stevekrouse.com/) idea, I felt I had to jump in.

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

I love it and it feels like a logical extension of [SLICE](https://paul.kinlan.me/slice-the-web/) and it's coming at a time of massive change in the software industry. Steve describes it as a protocol; I think it's also an ethos. Like [Progressive Web Apps](https://web.dev/progressive-web-apps/) were a way of building a site that integrated more deeply with the OS and had some core traits like working offline and being installable, etc., I think a Fabric-based site has a similar set of principles.

With the protocol and the principles described by Steve, I had to experiment. I've created a couple of experiences that touch on different angles of Fabric and Malleable Software:

1. This blog supports Fabric [[source](https://aifoc.us/_fabric/code)] - go to [aifoc.us/_fabric](https://aifoc.us/_fabric) and you can see the instructions that your agent can use to work with my site; it covers how to pair your agent too. Malleability and authorization are orthogonal: on this site it's my voice so I retain control, while it has Git built directly into the site so if you want to fork this and go off and do your own thing independently, you can. One thing I do like is that forks enable you to help me with my posts and fix issues or suggest changes based on your own experiences.

I think it's easier to reason about how to integrate agents and AI into new software than it is to take an existing application and force them in. The following four are all related:

2. [Prompt in a Box](/my-chrome-extensions-are-just-prompts/) [[source](https://github.com/PaulKinlan/prompt-in-a-box)] - A Chrome Extension that extends itself with your functionality and then births a new Chrome Extension that has that, err, extension of the extension baked in. The browser itself is already relatively malleable via extensions, it's just too hard for most people to build or change them, which means you are locked into what the browser vendor or extension developer decided is good. I think you should be in control of how your extensions work, and while extensions can't do Fabric directly, we could bring more of those principles into the extension ecosystem.
  {{< figure src="/images/fabric/prompt-in-a-box-studio.png" alt="Screenshot of the Prompt in a Box Extension Studio: a prompt.md editor on the left showing a prompt for a tab-organizer extension, and a live preview of the extension popup on the right with a Sorting Hat Tab Organizer dashboard, Sort & Group Tabs Now and an undo panel." caption="Edit prompt.md on the left, see the extension's popup render on the right, then export it as a standalone Chrome extension." >}}

3. [extensibleweb.app](https://extensibleweb.app) [[post](/extensible-web-apps/), [source](https://github.com/PaulKinlan/ExtensibleWebApps)] - Extensible web apps are web apps where you or your users can extend either the core functionality or the UI directly. You might not want to re-host an app (and move all your data) just to customize a small bit of UI or functionality, or bridge two systems together that the developer didn't originally intend. I worked on the concept that you (the developer) know the functionality you want to give your users, but you don't know how they might want to adapt it and make it their own, so you provide extension points throughout your web app.

{{< figure src="/images/fabric/extensibleweb-app.png" alt="Screenshot of extensibleweb.app: the homepage headed “Web apps that the people using them can change.”, with the Guided, Story, X-ray and Docs tabs, a chapter card saying the kernel is small and draws nothing, a learning notes box and a Customize button." caption="extensibleweb.app: an app the people using it can reshape, because the page is made of plugins." >}}

4. [fabric.builders](https://fabric.builders) [[source](https://fabric.builders/_fabric/try)] - An experiment and deployment of the [Fabric starter kit](https://github.com/PaulKinlan/fabric-starter-kit) that I created; it enables you to tie an external agent to this hosting platform and then use your agent to make changes to the site. You get access to a fork of the source and you (the new owner) can then merge the changes through pull requests back onto the live site.

{{< figure src="/images/fabric/fabric-builders.png" alt="Screenshot of fabric.builders: a blank page headed “This page is blank. Send your agent here to fill it.”, a box for what you want to make, and a panel titled “Give this to your agent” with a Copy button." caption="fabric.builders: the Fabric starter kit. You send your own agent to a blank site and it writes the app." >}}

5. [fabric.codes](https://fabric.codes) [[source](https://fabric.codes/_fabric/history)] - I started with a question: What if every app in the future is just a harness and model? This is an answer to that question and it takes fabric.builders one step further. You start with a blank slate and you ask the on-site agent to build what you need.

{{< figure src="/images/fabric/fabric-codes.png" alt="Screenshot of fabric.codes: a single box headed “What do you want to make?” with the placeholder “A packing list I can share with friends”, a Make it button and a Change this page button." caption="fabric.codes: a blank page that asks what you want to make, then becomes that app, with an agent inside the page that keeps changing it." >}}

So what if every new piece of software _is_ just a model and a harness fabric wrapped around it? I think this is _the_ way that much of software will develop in the future (although I expect it won't be sold that way - who the heck knows what Malleable Software is or why they even need it?).

While I think this idea (harness + model) will be the future of software, I am not sure that fabric.codes is _the_ instantiation of this concept, although I'm pretty excited about this site as it stands - it is Malleable and extensible software to the core. It has Git built in (think your App has GitHub built into its stack); an agent built in so you can extend it or even completely change it; and it's built on Fabric so your agent can work with me and my agents and extend your software. Right now it's hosted and deeply integrated into Cloudflare, but it would be quite possible (with the help of an agent) to build a portable execution environment.

You take the minimal harness, fork it and extend it and then you have your app. Magic.

I don't want an LLM Agent app (e.g., Claude) to be the only app that I ever use (it could very well get that way for many people); instead, I want the tools I use to be able to do similar things with creation and manipulation that Claude does, just built right into them.

You can start to see this in other harnesses like [Pi](https://pi.dev/), [DSH](https://github.com/deepseek-ai/deepseek-harness) and [Antigravity](https://antigravity.google/). They all have an extensible plugin layer that is extendable in-session and it turns out to be incredibly powerful and super convenient. If you look at [Pi-Roam](https://pi.dev/roam), you can see extensibility and the malleability of their platform at work (I've built a 3D printer manager, a GitHub task tracker and an SDLC fleet of agents to manage all of my projects).

This post leaves me with a lot more questions than I had before I went into this, and these are some of the next things that I want to work on:

- How malleable should software be, and where does control sit between the user and the developer (even when malleability and authorization are orthogonal)? A lot of people in OSS are comfortable with others changing, managing, and extending their own instance, yet it gets much harder to reason about if malleable software ideas (extensibility, forkability, etc.) are going to take off. You really have to design for this from the start. It wasn't until I saw how the Pi team works (and later the DeepSeek folks) that I really grokked the idea of a tiny core. It is intentional, requires a lot of restraint from the original app author, and I think it's going to be very hard for people to back-port malleability into existing web apps.
- Once you fork an app that hosts its own code, how do you make it easily hostable for people so they don't have to go through all the same deployment questions, and when should you extend small bits of UI or bridge two systems in place without moving your data (like in extensibleweb.app)? Portability is a hard one too. I used Cloudflare because it was easy, and looking at the slanging matches between Vercel and Cloudflare, it doesn't seem clear to me that there will ever be clean portability between services. That being said, LLMs are incredible at translating concepts, architectures, and code between systems relatively quickly, so having access to the source and a good LLM might be enough.
- How is malleable software actually run: in one harness where all your apps live, or in many app-centric harnesses like fabric.codes that are specialised to the job? This is actually the big question for me, and a meta question about the future of the browser and the web. I want more sites and experiences that people go to. I want people with far more skill and experience than me defining new ways of working. That being said, the allure of an everything app is strong.
- Can we bring more of Fabric's principles into the browser extension ecosystem? I hadn't thought about this at all until now, and one of my next things to think about is how we build a completely malleable browser.

Coming back to the question in the title: what if source control was built into the app, and what if every app in the future is just a harness and a model? I think this might be one of the defining pieces of the future of OSS. We now have the tools to manage a lot of what GitHub built up (hosting and community), to maintain and grow open source, and to make it easier than ever for people to contribute to a read/write web (with their agents). We just need to build our next set of software to include [Steve's Fabric principles](https://stevekrouse.com/fabric#principles). We have a chance now to move away from GitHub and bring collaboration directly into our projects and apps.
