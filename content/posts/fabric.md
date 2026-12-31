---
title: add a nice fabric to our apps
seotitle: ""
slug: fabric
description: "Software development is changing and the very concepts of open
  source. Steve Krouse's Fabric protocol might help us get control of our apps
  and give you control of how you use use other peoples apps."
date: 2026-12-29T20:01:27.590Z
draft: true
authors:
  - paulkinlan
---
Readers of this site will know that I've been spending time thinking about Extensible and Malleable software, and when by chance I saw my pal [Steve Krouse](https://stevekrouse.com/fabric) was also thinking about it with his [Fabric](https://fabric.stevekrouse.com/) idea, I felt I had to jump in.

There's a couple of things I like about his idea, firstly his blog has some really nice ways to create posts, edit them, and then have agents come in and collaborate with him on them.... Now my agents can work with his site too.  Secondly, and more importantly his goals of a malleable software stack that is open, decentralized and forkable is very close to my heart having grown up on and around the Web and is something that I think remains unique and critical for the future of the web.

Over the last year I've been watching software development changing at a pace that we've never seen and seeing the downstream impacts it has on the community that I've been in for 30 years. For example, the very concepts that drive OSS (via github) are changing and being impacted by LLMs and peoples agents and it's something that I've been trying to reason about the last year or so. People are closing their repositories to pull requests because they can't keep up and it's easier to own and issue a prompt to fix an issue than manage the PR. 

It got me thinking about an idea that has been rattling around in my head for a little bit. One of the principles of OSS is that you should be able to edit, extend and have ownership over the software that you use. Prior to GitHub it was a lot harder to contribute back to OSS projects. Now with agents make it easy to change anything *and* OSS owners almost effectively stopping direct contributions, then we might be getting back to a pre-github moment. What's different now though is that our LLMs can do anything, so why not just have the software be extendable from it's core? What if source control was built into the app? 

I had to experiment.

I've created a couple of experiences that I want to quickly share that touch on a couple of different angles of the Malleable software concept:

* This blog supports Fabric - go to aifoc.us/_fabric and you can see the instructions that your agent can use to work with my site, it covers how to pair your agent too. It's not completley malleable, but it's getting there and I'm not sure how you would want to fork this for yourself, but you can. One thing I do like is that forks enable you to help me with my posts and fix issues or suggest changes based on your own experiences.

I think that new software is a easier to reason about how to integrate agents and AI in than it is to take an existing application and force it in. So I've spent some time thinking about what it means for software to be either AI-first or Agentic.  The following 4 are all realated

* Prompt in box [[source](https://github.com/PaulKinlan/prompt-in-a-box)] - A Chrome Extension that extends itself with your functionality and then births a new Chrome Extension that has that, err, extension of the extension baked in.
  {{< figure src="/images/fabric/prompt-in-a-box-studio.png" alt="Screenshot of the Prompt in a Box Extension Studio: a prompt.md editor on the left showing a prompt for a tab-organizer extension, and a live preview of the extension popup on the right with a Sorting Hat Tab Organizer dashboard, Sort & Group Tabs Now and an undo panel." caption="Edit prompt.md on the left, see the extension's popup render on the right, then export it as a standalone Chrome extension." >}}
  
* [extensibleweb.app](https://extensibleweb.app) [[source](https://github.com/PaulKinlan/ExtensibleWebApps)] - Extensible web apps are web apps that you or users can extend either the core functionality or the UI directly. I worked on the concept that you (the developer) know the functionality that you want to give to your users, but you don't know how they might want to adapt it and make it their own, so you can provide extension points at nearly every single point in your web app.

{{< figure src="/images/fabric/extensibleweb-app.png" alt="Screenshot of extensibleweb.app: the homepage headed “Web apps that the people using them can change.”, with the Guided, Story, X-ray and Docs tabs, a chapter card saying the kernel is small and draws nothing, a learning notes box and a Customize button." caption="extensibleweb.app: an app the people using it can reshape, because the page is made of plugins." >}}

* [fabric.builders](https://fabric.builders) - is an experiment and a deployment of the [Fabric starter kit](https://github.com/PaulKinlan/fabric-starter-kit) that I created and it enables you to tie an external agent to this hosting platform and then use your agent to make changes to the site. You get access to a fork of the source and you (the new owner) can then merge the changes through pull requests back on to the live site.

{{< figure src="/images/fabric/fabric-builders.png" alt="Screenshot of fabric.builders: a blank page headed “This page is blank. Send your agent here to fill it.”, a box for what you want to make, and a panel titled “Give this to your agent” with a Copy button." caption="fabric.builders: the Fabric starter kit. You send your own agent to a blank site and it writes the app." >}}

* [fabric.codes](https://fabric.codes) [[source](https://github.com/PaulKinlan/fabric-harness)] -  I started with question: What if every app in the future is just a harness and model? This is an answer to that question and it takes fabric.builders one step further. You start with a blank slate and you ask the on-site agent to build what you need.





{{< figure src="/images/fabric/fabric-codes.png" alt="Screenshot of fabric.codes: a single box headed “What do you want to make?” with the placeholder “A packing list I can share with friends”, a Make it button and a Change this page button." caption="fabric.codes: a blank page that asks what you want to make, then becomes that app, with an agent inside the page that keeps changing it." >}}

So what if every new piece of software _is_ just a model and a harness wrapped around it... I think this is _the_ way that much of software will develop in the future (although I expect it won't be sold that way - who the heck knows what Malleable Software is or why they even need it).

While I think this idea (harness + model) will be the future of software, I am not sure that fabric.codes is _the_  instantiation of this concept, although I'm pretty excited about this site as it stands - it is Malleable and extensible software to the core. It has Git built in (think your App has Github built into its stack); an agent built in so you can extend it or even completely change it; built on fabric so your agent can work with me and my agents and extend your software. Right now it's hosted and deeply integrated in to CloudFlare, but it would be quite possible (with the help of an agent) to build a portable execution environment.

You take the minimal harness, fork it and extend it and then you have your app. Magic.

I don't want an LLM Agent app (i.e, Claude) to be the only app that I ever use (it could very well get that way for many people), instead I want the tools I use to be able to do similar things with creation and manipulation that Claude does just built right into it.

You can start to see this other harnesses like Pi, DSH and Antigravity. They all have an extensible plugin layer that is extendable in-session and it turns out to be incredibly powerful and super convenient. If you look at Pi-Roam, you can see extensibility and the malleability of their platform at work (I've built a 3d printer manager, a github task tracker and a SDLC fleet of agents to manage all of my projects), it's incredibly powerful, so I think the question will not be "Is Malleable software the fututre" it will be "How is it run", in one harness where all your apps are, or in app-centric harness like fabric.codes.

