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
{{ with .Params.hypothesis -}}
{{ if or .claim .confirm_signal .falsify_signal -}}
## Hypothesis

{{ with .claim }}- **Claim:** {{ . }}
{{ end -}}
{{ with .confirm_signal }}- **Confirms it:** {{ . }}
{{ end -}}
{{ with .falsify_signal }}- **Falsifies or bounds it:** {{ . }}
{{ end }}
{{ end -}}
{{ end -}}
{{ with .Params.why }}> **Why this exists:** {{ . }}

{{ end -}}
{{ .RenderShortcodes }}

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
