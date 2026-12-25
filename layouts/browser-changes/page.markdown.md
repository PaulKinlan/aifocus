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

{{- with .OutputFormats.Get "html" }}
Canonical: {{ .Permalink }}
{{- end }}
{{- with .File }}
{{- $srcPath := printf "content/%s" (replace .Path "\\" "/") }}
Source: {{ $srcPath }} ({{ printf "https://aifoc.us/browser-changes/_fabric/source/live/%s" $srcPath }})
Fabric: https://aifoc.us/browser-changes/_fabric
Comment / feedback (no account needed): POST plain text to https://aifoc.us/browser-changes/_fabric/inbox (mention this page URL; add "Reply-To: https://example.com/hook" for owner replies).
Suggest edits (no account needed): POST plain text or JSON {"note": "...", "base": "live", "changes": [{"path": "{{ $srcPath }}", "old": "...", "new": "..."}]} to https://aifoc.us/browser-changes/_fabric/pull-requests.
{{- else }}
Fabric: https://aifoc.us/browser-changes/_fabric
Comment / feedback (no account needed): POST plain text to https://aifoc.us/browser-changes/_fabric/inbox (mention this page URL; add "Reply-To: https://example.com/hook" for owner replies).
{{- end }}
