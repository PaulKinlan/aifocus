# {{ .Title }}

{{ with .Description }}> {{ . }}

{{ end -}}
{{- with .Params.week -}}
_Week {{ . }}{{ with $.Params.window_start }} ({{ . }}{{ with $.Params.window_end }} to {{ . }}{{ end }}){{ end }}_
{{ else -}}
_Published {{ .Date.Format "2 January 2006" }}_
{{ end }}
{{ with .Params.highlights -}}
## Highlights

{{ range . }}- **{{ .key }}:** {{ .note }}
{{ end }}
{{ end -}}
{{ .RenderShortcodes }}

---

{{ partial "fabric-markdown-footer.md" . }}
