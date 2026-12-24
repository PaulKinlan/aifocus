{{- $chart := index (index site.Data.statsreports .Page.Params.run_date).charts (.Get 0) -}}
![{{ $chart.alt }}]({{ printf "/images/stats/%s/%s-%s.png" .Page.Params.run_date (.Get 0) $chart.png | absURL }})
