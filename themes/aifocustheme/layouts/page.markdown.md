{{- $authorKeys := .Page.Params.authors | default (slice .Site.Params.defaultAuthor) -}}
{{- $authors := slice -}}
{{- range $authorKeys -}}
  {{- with index site.Params.authors . -}}
    {{- $authors = $authors | append .name -}}
  {{- end -}}
{{- end -}}
# {{ .Title }}

{{ with .Description }}> {{ . }}

{{ end -}}
{{- with $authors }}_By {{ delimit . ", " " and " }} — {{ $.Date.Format "2 January 2006" }}_
{{ end }}
{{ .RenderShortcodes }}

---

{{ with .GetTerms "tags" -}}
Tags: {{ range $i, $t := . }}{{ if $i }}, {{ end }}`{{ .LinkTitle }}`{{ end }}

{{ end -}}
{{- with .OutputFormats.Get "html" -}}
Canonical: {{ .Permalink }}
{{- end }}
{{- $fabricHref := "/_fabric" -}}
{{- if eq .Section "stats" }}{{ $fabricHref = "/stats/_fabric" }}{{- else if eq .Section "browser-changes" }}{{ $fabricHref = "/browser-changes/_fabric" }}{{- end }}
{{- with .File }}
{{- $srcPath := printf "content/%s" (replace .Path "\\" "/") }}
Source: {{ $srcPath }} ({{ printf "https://aifoc.us/_fabric/source/live/%s" $srcPath }})
Fabric: https://aifoc.us{{ $fabricHref }}
Comment / feedback (no account needed): POST plain text to https://aifoc.us{{ $fabricHref }}/inbox (mention this page URL; add "Reply-To: https://example.com/hook" for owner replies).
Suggest edits (no account needed): POST plain text or JSON {"note": "...", "base": "live", "changes": [{"path": "{{ $srcPath }}", "old": "...", "new": "..."}]} to https://aifoc.us{{ $fabricHref }}/pull-requests.
{{- if eq $.Section "posts" }}
Suggest new words for this page (no account needed): GET {{ ($.OutputFormats.Get "html").Permalink }}api/suggest for its text and how to send them.
{{- end }}
{{- else }}
Fabric: https://aifoc.us{{ $fabricHref }}
Comment / feedback (no account needed): POST plain text to https://aifoc.us{{ $fabricHref }}/inbox (mention this page URL; add "Reply-To: https://example.com/hook" for owner replies).
{{- end }}
