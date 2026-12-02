---
title: "{{ replace .File.ContentBaseName "-" " " | lower }}"
seotitle: ""
description: ""
date: {{ .Date }}
draft: false
authors:
  - paulkinlan
# Nest related labs inside topic folders, e.g. content/labs/<track>/<slug>.md
# Lifecycle status: "idea" -> "experiment" -> "iterating" -> "graduated"
# When graduating a lab into a full essay in content/posts/<slug>.md:
#   1. Publish the essay in content/posts/<slug>.md
#   2. Set lab_status: "graduated" and graduated_post: "/<slug>/"
lab_status: "experiment"
layer: ""
why: ""
enables: ""
how_it_works: []
  # - "Step 1: Click ... and observe ..."
glossary: []
  # - term: "Example Web API"
  #   summary: "One plain sentence explaining what it does and why this lab uses it."
  #   href: "https://developer.mozilla.org/..."
inspiration_posts: []
  # - title: "post title"
  #   href: "/post-slug/"
hypothesis:
  claim: ""
  confirm_signal: ""
  falsify_signal: ""
open_questions: []
  # - "Next concrete question to test."
iterations: []
  # - date: "{{ now.Format "2006-01-02" }}"
  #   summary: "Initial prototype."
related_labs: []
  # - title: "related lab"
  #   href: "/labs/<track>/<other-slug>/"
  #   note: "How these experiments connect."
live_url: "https://{{ .File.ContentBaseName }}.kinlan-test.workers.dev"
demo_app_url: ""
demo_app_label: ""
repo_url: "https://github.com/PaulKinlan/{{ .File.ContentBaseName }}"
embed_height: 760
primitives: []
graduated_post: ""
---

## What this lab tests

Notes on what this experiment tests and what the implementation demonstrates.
