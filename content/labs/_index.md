---
title: "labs"
seotitle: "Web platform and AI labs — live experiments in development"
description: "Experimental web platform and AI prototypes in active development. Runnable immediately under /labs/ and kept off the main essay RSS feed until graduated."
outputs: ["html", "rss", "json", "markdown"]
cascade:
  - target:
      kind: page
    build:
      list: local
      render: always
      publishResources: true
---

I build a lot of demos and scratchpad ideas when I am thinking about what posts to write next, so I decided to create this section as a working bench for small, runnable web platform and AI experiments. Each lab opens with why the problem matters, what it opens up if the pattern holds, and a step-by-step guide to running its tests, plus links to the browser specs and protocols behind them. Every lab here is public and inspectable while it is still rough, but kept off the homepage and main RSS feed (`/index.xml`) until it matures enough to graduate into a full essay.

I use LLMs a lot to help me iterate on ideas. All of these labs look quite similar because I've taken many of my older ideas and standardised them a bit and moved them on to a consistent hosting platform (Cloudflare in this case). During this transition I also decided to clean them up and modernize them a bit.

If you want updates as new experiments land, subscribe to the separate [labs feed](/labs/index.xml).
