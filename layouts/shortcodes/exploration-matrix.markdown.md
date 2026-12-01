| Prototype | Layer | Status | Core Primitives | Problem Statement | Links |
| --- | --- | --- | --- | --- | --- |
{{ range site.Data.explorations -}}
| [**{{ .name }}**]({{ .labPath | default (printf "/labs/%s/" .slug) }}) (`{{ .slug }}`) | {{ .layer }} | {{ .status }} | {{ delimit .primitives ", " }} | {{ .problem }} | {{ if .liveUrl }}[Live]({{ .liveUrl }}) {{ end }}{{ if .repoUrl }}[Source]({{ .repoUrl }}) {{ end }}{{ range .relatedPosts }}[{{ .title }}]({{ .href }}) {{ end }}|
{{ end }}
