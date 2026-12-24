#!/usr/bin/env python3
"""
tools/stats/collect-uatracer.py - what AI crawlers do with one test page, from
the ua-tracer open dataset, written as a run CSV for tools/stats/build.py.

    python3 tools/stats/collect-uatracer.py --series crawler-javascript

No credentials. ua-tracer (https://uatracer.com) serves a page whose parts each
come from their own address, so the requests show what a visitor loaded and ran.
Its public dataset has one entry per page load, one folder per UTC day:
https://uatracer.com/data/v1/daily/<day>/. Every file is checked against the
SHA-256 in that day's manifest, and a month with a day missing is skipped until
the dataset has it, so the same month always gives the same count.

A page load counts for a crawler when its user agent holds tools[].token and the
visitor passes tools[].basis: "verified" (the address belongs to the operator),
"signed" (a valid Web Bot Auth signature) or "claimed" (the name only, for
operators whose addresses ua-tracer does not check).

metric:
  visits   page loads by that crawler
  scripts  % of those on which JavaScript ran
The share leaves out a crawler in a month with fewer than `min_visits` page
loads, and any month before tools[].since. Only counts are written: the dataset
has shortened addresses and user agents, and neither is copied.

Do not add a share of visits that loaded images, CSS or other files. The dataset
lists every file requested for a page load, whoever asked, and other crawlers
often come back for them: it would credit meta-webindexer with files on all 52
of its September 2026 visits, when it asked for any on 3. Script requests are
rarely affected (1 OAI-SearchBot visit in July 2026).
"""

import gzip
import hashlib
import io
import json
import re
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

from collector_common import (MAX_RESPONSE_BYTES, UA, CollectorDataError, fetch_json_capped, pending_months,
                              series_args, write_rows)

BASE = "https://uatracer.com/data/v1"
# A day is about 1 MiB unpacked; far more than that is not a busy day.
MAX_UNPACKED_BYTES = 32 << 20
PART_NAME = re.compile(r"[\w.-]+\.ndjson\.gz")
# Requests that only happen once a script on the page has run. js_ran and the
# first two rely on an image, which some renderers skip; the others do not.
RAN = {"js-ran", "module-ran", "fetch-ran", "worker-ran", "wasm-ran"}
BASES = {
    "verified": lambda row: row["verified_status"] == "verified",
    "signed": lambda row: bool((row["web_bot_auth"] or {}).get("verified")),
    "claimed": lambda row: True,
}
METRICS = {
    "visits": None,
    "scripts": lambda row: bool(row["js_ran"] or RAN & set(row["kinds"])),
}


def fetch_part(url, sha256):
    """The rows of one gzipped file, refused unless it matches its checksum."""
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=60) as resp:
        packed = resp.read(MAX_RESPONSE_BYTES + 1)
    if len(packed) > MAX_RESPONSE_BYTES:
        raise CollectorDataError(f"response from {url} exceeds {MAX_RESPONSE_BYTES} bytes; refusing to parse")
    if hashlib.sha256(packed).hexdigest() != sha256:
        raise CollectorDataError(f"{url} does not match the SHA-256 in its manifest")
    text = gzip.GzipFile(fileobj=io.BytesIO(packed)).read(MAX_UNPACKED_BYTES + 1)
    if len(text) > MAX_UNPACKED_BYTES:
        raise CollectorDataError(f"{url} unpacks to more than {MAX_UNPACKED_BYTES} bytes")
    return [json.loads(line) for line in text.splitlines() if line]


def fetch_day(day, expected):
    """Every page load of one UTC day; expected is its row count in the index."""
    root = f"{BASE}/daily/{day}/"
    rows = []
    for part in fetch_json_capped(root + "manifest.json")["parts"]:
        name = part["key"].rsplit("/", 1)[-1]
        if not PART_NAME.fullmatch(name):
            raise CollectorDataError(f"uatracer {day}: unexpected file name {name!r}")
        rows += fetch_part(root + name, part["sha256"])
    if len(rows) != expected or any(not row["ts"].startswith(day) for row in rows):
        raise CollectorDataError(f"uatracer {day}: the rows do not match the index")
    return rows


def days_between(start, end):
    first, last = date.fromisoformat(start), date.fromisoformat(end)
    return [(first + timedelta(days=n)).isoformat() for n in range((last - first).days + 1)]


def measure(series, tool, start, rows):
    """(value, page loads) for one crawler in one month, or None for no reading."""
    test = METRICS[series["metric"]]
    mine = [r for r in rows if tool["token"].lower() in (r["ua"] or "").lower() and BASES[tool["basis"]](r)]
    if test is None:
        return len(mine), len(mine)
    if len(mine) < series["min_visits"] or start < tool.get("since", ""):
        return None
    return round(100 * sum(map(test, mine)) / len(mine), 1), len(mine)


def main():
    series, run_date, full = series_args(__doc__, "uatracer")
    index = {d["day"]: d["rows"] for d in fetch_json_capped(f"{BASE}/index.json")["days"]}
    out = []
    with ThreadPoolExecutor(6) as pool:
        for start, end in pending_months(series, run_date, full):
            days = days_between(start, end)
            missing = [d for d in days if d not in index]
            if missing:
                print(f"  {start[:7]}: not complete in the dataset yet ({len(missing)} days missing, first {missing[0]})")
                continue
            rows = [r for day in pool.map(lambda d: fetch_day(d, index[d]), days) for r in day]
            for tool in series["tools"]:
                reading = measure(series, tool, start, rows)
                if reading:
                    out.append((tool["name"], start, end, reading[0], f"{BASE}/index.json", reading[1]))
    write_rows(series, run_date, out)


if __name__ == "__main__":
    main()
