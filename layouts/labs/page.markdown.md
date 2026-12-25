{{- $status := .Params.lab_status | default "experiment" -}}
{{- $insp := .Params.inspiration_posts | default .Params.related_posts | default slice -}}
# {{ .Title }}

- Status: `{{ $status }}`
{{- if ne .CurrentSection .FirstSection }}
- Track: [{{ .CurrentSection.Title }}]({{ .CurrentSection.Permalink }})
{{- end }}
{{- with .Params.layer }}
- Layer: {{ . }}
{{- end }}
- Updated: {{ .Date.Format "2 January 2006" }}
{{- with .Params.live_url }}
- Live demo: {{ . }}
{{- end }}
{{- with .Params.demo_app_url }}
- Real-world demo app: {{ . }}
{{- end }}
{{- with .Params.repo_url }}
- Source: {{ . }}
{{- end }}
{{- with .Params.graduated_post }}
- Graduated essay: {{ . | absURL }}
{{- end }}

{{ if gt (len $insp) 0 -}}
## Inspired by

{{ range $insp }}- [{{ .title }}]({{ .href | absURL }})
{{ end }}
{{ end -}}
{{ with .Params.why }}## Why this matters

{{ . }}

{{ end -}}
{{ with .Params.enables }}## What this opens up

{{ . }}

{{ end -}}
{{ with .Params.how_it_works -}}
## How the tests work

{{ range $i, $step := . }}{{ add $i 1 }}. {{ $step }}
{{ end }}

{{ end -}}
{{ with .Params.hypothesis -}}
{{ if or .claim .confirm_signal .falsify_signal -}}
## Hypothesis

{{ with .claim }}- **Claim:** {{ . }}
{{ end -}}
{{ with .confirm_signal }}- **Confirms it:** {{ . }}
{{ end -}}
{{ with .falsify_signal }}- **Bounds or disproves it:** {{ . }}
{{ end }}
{{ end -}}
{{ end -}}
{{ .RenderShortcodes }}

{{ with .Params.glossary -}}
## Key terms & further reading

{{ range . }}- {{ if .href }}[{{ .term }}]({{ .href }}){{ else }}**{{ .term }}**{{ end }} — {{ .summary }}
{{ end }}
{{ end -}}
{{ with .Params.open_questions -}}
## Open questions to iterate on

{{ range . }}- {{ . }}
{{ end }}
{{ end -}}
{{ with .Params.iterations -}}
## Iteration log

{{ range . }}- {{ with .date }}**{{ . }}:** {{ end }}{{ .summary }}
{{ end }}
{{ end -}}
{{ with .Params.primitives -}}
## Primitives tested

{{ range . }}- `{{ . }}`
{{ end }}
{{ end -}}
{{ with .Params.related_labs -}}
## Connected labs in other tracks

{{ range . }}- [{{ .title }}]({{ .href | absURL }}){{ with .note }} — {{ . }}{{ end }}
{{ end }}
{{ end -}}
---

{{- with .OutputFormats.Get "html" }}
Canonical: {{ .Permalink }}
{{- end }}
{{- with .File }}
{{- $srcPath := printf "content/%s" (replace .Path "\\" "/") }}
Source: {{ $srcPath }} ({{ printf "https://aifoc.us/_fabric/source/live/%s" $srcPath }})
Fabric: https://aifoc.us/_fabric
Comment / feedback (no account needed): POST plain text to https://aifoc.us/_fabric/inbox (mention this page URL; add "Reply-To: https://example.com/hook" for owner replies).
Suggest edits (no account needed): POST plain text or JSON {"note": "...", "base": "live", "changes": [{"path": "{{ $srcPath }}", "old": "...", "new": "..."}]} to https://aifoc.us/_fabric/pull-requests.
{{- else }}
Fabric: https://aifoc.us/_fabric
Comment / feedback (no account needed): POST plain text to https://aifoc.us/_fabric/inbox (mention this page URL; add "Reply-To: https://example.com/hook" for owner replies).
{{- end }}
