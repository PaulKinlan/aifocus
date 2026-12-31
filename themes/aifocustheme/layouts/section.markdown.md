# {{ .Title }}

{{ with .Description }}> {{ . }}

{{ end -}}
{{ with .RenderShortcodes }}{{ . }}

{{ end -}}
{{- $sections := .Sections -}}
{{- $pages := (where .RegularPages "Draft" false).ByDate.Reverse -}}
{{- if gt (len $sections) 0 -}}
## Sections

{{ range $sections }}- [{{ .Title }}]({{ .Permalink }}){{ with .Description }} — {{ . }}{{ end }}
{{ end }}
{{ end -}}
{{- if gt (len $pages) 0 -}}
## Entries

{{ range $pages }}- {{ if not .Date.IsZero }}{{ .Date.Format "2006-01-02" }} {{ end }}[{{ .Title }}]({{ .Permalink }}){{ with .Description }} — {{ . }}{{ end }}
{{ end }}
{{ end -}}
---

{{ partial "fabric-markdown-footer.md" . }}
