# {{ .Title }}

{{ with .Description }}> {{ . }}

{{ end -}}
{{ with .RenderShortcodes }}{{ . }}

{{ end -}}
{{- $sections := .Sections -}}
{{- $pages := .RegularPages.ByDate.Reverse -}}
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

{{- $fabricHref := "/_fabric" -}}
{{- if eq .Section "stats" }}{{ $fabricHref = "/stats/_fabric" }}{{- else if eq .Section "browser-changes" }}{{ $fabricHref = "/browser-changes/_fabric" }}{{- end }}
{{- with .OutputFormats.Get "html" }}
Canonical: {{ .Permalink }}
{{- end }}
Fabric: https://aifoc.us{{ $fabricHref }}
Comment / feedback (no account needed): POST plain text to https://aifoc.us{{ $fabricHref }}/inbox (mention this page URL; add "Reply-To: https://example.com/hook" for owner replies).
Suggest edits (no account needed): POST plain text or JSON to https://aifoc.us{{ $fabricHref }}/pull-requests.
