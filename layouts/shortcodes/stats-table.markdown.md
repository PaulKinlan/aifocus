| Figure | Now | Change in a quarter | Usual wobble | Reading |
|---|---|---|---|---|
{{- range (index site.Data.statsreports .Page.Params.run_date).table }}
| {{ .label }} ({{ .unit }}) | {{ .now_text }} | {{ .change_text }} | ±{{ .wobble_pct }}% | {{ .verdict }} |
{{- end }}
