{{- /* The canonical link and Fabric addresses at the end of every Markdown page.
       Context: the page. A section list (.Kind "section") has no source line. */ -}}
{{- $origin := strings.TrimSuffix "/" site.BaseURL -}}
{{- $scope := "" -}}
{{- if in (slice "stats" "browser-changes") .Section }}{{ $scope = printf "/%s" .Section }}{{ end -}}
{{- $fabric := printf "%s%s/_fabric" $origin $scope -}}
{{- $html := .OutputFormats.Get "html" -}}
{{- with $html }}Canonical: {{ .Permalink }}
{{ end }}
{{- $srcPath := "" -}}
{{- if .IsPage }}{{ with .File }}{{ $srcPath = printf "content/%s" (replace .Path "\\" "/") }}{{ end }}{{ end -}}
{{- with $srcPath }}Source: {{ . }} ({{ $fabric }}/source/live/{{ . }})
{{ end -}}
Fabric: {{ $fabric }}
Comment / feedback (no account needed): POST plain text to {{ $fabric }}/inbox (mention this page URL; add "Reply-To: https://example.com/hook" for owner replies).
{{- if $srcPath }}
Suggest edits (no account needed): POST plain text or JSON {"note": "...", "base": "live", "changes": [{"path": "{{ $srcPath }}", "old": "...", "new": "..."}]} to {{ $fabric }}/pull-requests.
{{- if and (in (slice "posts" "drafts") .Section) $html }}
Suggest new words for this page (no account needed): GET {{ $html.Permalink }}api/suggest for its text and how to send them.
{{- end }}
{{- else if not .IsPage }}
Suggest edits (no account needed): POST plain text or JSON to {{ $fabric }}/pull-requests.
{{- end }}