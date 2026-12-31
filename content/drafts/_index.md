---
title: "drafts"
outputs: []
sitemap:
  disable: true
build:
  render: never
  list: never
cascade:
  - target:
      kind: page
    outputs:
      - html
      - markdown
    sitemap:
      disable: true
    build:
      render: always
      list: never
    params:
      unlisted: true
---
