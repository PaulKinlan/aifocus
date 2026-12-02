{{- $labsRoot := site.GetPage "/labs" -}}
{{- with $labsRoot -}}
{{- range sort .Sections ".Params.track_order" "asc" }}
{{- $trackLabs := partial "labs-collect.html" . }}

### [{{ .LinkTitle }}]({{ .RelPermalink }}) ({{ len $trackLabs }})
{{- with .Description }}

{{ . }}
{{- end }}
{{ range $trackLabs }}
- [{{ .LinkTitle }}]({{ .RelPermalink }}){{ with .Description }} — {{ . }}{{ end }}{{ if or .Params.live_url .Params.repo_url }} ({{ with .Params.live_url }}[Live demo]({{ . }}){{ end }}{{ if and .Params.live_url .Params.repo_url }} · {{ end }}{{ with .Params.repo_url }}[Source]({{ . }}){{ end }}){{ end }}
{{- end }}
{{- end }}
{{- end }}
