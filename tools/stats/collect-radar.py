#!/usr/bin/env python3
"""
tools/stats/collect-radar.py - bot and agent figures from the Cloudflare Radar
API, written as a run CSV for tools/stats/build.py.

    python3 tools/stats/collect-radar.py --series radar-request-share

Needs a Cloudflare API token with the Account > Radar > Read permission, in
CF_RADAR. In a Claude cloud session the token can instead be a
network secret for api.cloudflare.com: the proxy adds it to the request and no
variable is set, so the collector sends a placeholder.

One request per calendar month still to measure. "metric" picks the endpoint:
  readiness      /radar/agent_readiness/summary/CHECK: the last weekly scan on or
                 before the month's end, as a share of the domains scanned
  request-share  /radar/bots/crawlers/summary/CLIENT_TYPE: percent of requests
  purpose        /radar/ai/bots/summary/CRAWL_PURPOSE: percent of AI bot requests
  crawl-refer    /radar/bots/crawlers/summary/CRAWL_REFER_RATIO: pages crawled for
                 each visit sent back
tools[].key is the field to read from the response's summary_0.
"""

import json
import math
import os
import time
import urllib.error
import urllib.parse
from datetime import date, timedelta

from collector_common import (UA, CollectorDataError, fetch_json_capped, finite_in_range, non_negative_int,
                              pending_months, series_args, write_rows)

API = "https://api.cloudflare.com/client/v4/radar"
ATTEMPTS = 5
MAX_WAIT = 300
METRICS = {
    "readiness": ("agent_readiness/summary/CHECK", "https://radar.cloudflare.com/ai-insights"),
    "request-share": ("bots/crawlers/summary/CLIENT_TYPE", "https://radar.cloudflare.com/bots"),
    "purpose": ("ai/bots/summary/CRAWL_PURPOSE", "https://radar.cloudflare.com/ai-insights"),
    "crawl-refer": ("bots/crawlers/summary/CRAWL_REFER_RATIO", "https://radar.cloudflare.com/ai-insights"),
}


def fetch(path, params):
    headers = {"User-Agent": UA, "Authorization": f"Bearer {os.environ.get('CF_RADAR') or 'set-by-proxy'}"}
    for attempt in range(1, ATTEMPTS + 1):
        try:
            data = fetch_json_capped(f"{API}/{path}?{urllib.parse.urlencode(params)}", headers=headers)
            break
        except urllib.error.HTTPError as err:
            if err.code in (400, 401, 403):
                detail = err.read(2000).decode("utf-8", "replace")
                raise SystemExit(f"Cloudflare Radar refused the request (HTTP {err.code}). It needs an API token with "
                                 f"Account > Radar > Read; see tools/stats/README.md. {detail}") from err
            wait = err.headers.get("Retry-After", "") if err.headers else ""
            wait = int(wait) if wait.isdecimal() else 60
            if err.code != 429 or attempt == ATTEMPTS or wait > MAX_WAIT:
                raise
            print(f"  [rate limit] waiting {wait + 1}s", flush=True)
            time.sleep(wait + 1)
    if not data.get("success") or "summary_0" not in data.get("result", {}):
        raise CollectorDataError(f"radar {path}: unexpected response {json.dumps(data)[:200]}")
    return data["result"]


def month_values(metric, start, end):
    """{key: value} for one month, in the unit the series is published in."""
    path, _ = METRICS[metric]
    if metric == "readiness":
        result = fetch(path, {"date": end})
        scanned = non_negative_int(result["meta"]["successfulDomains"], f"radar readiness {end} domains")
        day = result["meta"]["date"]
        if not start <= day <= end or not scanned:
            raise CollectorDataError(f"radar readiness: no scan between {start} and {end} (nearest {day})")
        return {k: round(non_negative_int(v, f"radar readiness {day} {k}") / scanned * 100, 4)
                for k, v in result["summary_0"].items()}, f"{scanned} domains on {day}"
    after = (date.fromisoformat(end) + timedelta(days=1)).isoformat()
    result = fetch(path, {"dateStart": f"{start}T00:00:00Z", "dateEnd": f"{after}T00:00:00Z"})
    ceiling = None if metric == "crawl-refer" else 100
    out = {}
    for key, raw in result["summary_0"].items():
        # Radar reports "inf" when an operator crawled but sent no visits back.
        if metric == "crawl-refer" and math.isinf(float(raw)):
            continue
        out[key] = round(finite_in_range(raw, 0, ceiling, f"radar {metric} {start[:7]} {key}"), 3)
    return out, ""


def main():
    series, run_date, full = series_args(__doc__, "radar")
    metric = series["metric"]
    rows = []
    for start, end in pending_months(series, run_date, full):
        values, note = month_values(metric, start, end)
        rows += [(t["name"], start, end, values[t["key"]], METRICS[metric][1], note)
                 for t in series["tools"] if t["key"] in values]
    write_rows(series, run_date, rows)


if __name__ == "__main__":
    main()
