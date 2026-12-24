#!/usr/bin/env python3
"""
tools/stats/collect-stackexchange.py - new questions per month on Stack Exchange
sites, written as a run CSV for tools/stats/build.py.

    python3 tools/stats/collect-stackexchange.py --series stackoverflow-questions

No credentials: without a key the API allows 300 requests a day from one
address. One request per site and month:
https://api.stackexchange.com/2.3/questions?site=<site>&filter=total&fromdate=&todate=
Counts are questions created in the month (UTC) that still exist, so a month
falls a little when old questions are deleted. "resample" measures recent
months again. The allowance is shared by everyone behind the same address, so a run
that hits it keeps the months it has and the next run continues.
"""

import calendar
import gzip
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date

from collector_common import (MAX_RESPONSE_BYTES, UA, CollectorDataError, non_negative_int, pending_months,
                              series_args, write_rows)

API = "https://api.stackexchange.com/2.3/questions"
ATTEMPTS = 6


class QuotaSpent(Exception):
    """The day's requests for this address are used up; what was measured stands."""


def read_json(resp):
    raw = resp.read(MAX_RESPONSE_BYTES + 1)
    if len(raw) > MAX_RESPONSE_BYTES:
        raise CollectorDataError("stackexchange response exceeds the 1 MiB cap")
    if raw[:2] == b"\x1f\x8b":  # the API compresses even when not asked to
        raw = gzip.decompress(raw)
    return json.loads(raw)


def count(site, start, end):
    lo = calendar.timegm(date.fromisoformat(start).timetuple())
    hi = calendar.timegm(date.fromisoformat(end).timetuple()) + 86399
    q = urllib.parse.urlencode({"site": site, "filter": "total", "fromdate": lo, "todate": hi})
    label = f"stackexchange {site} {start[:7]}"
    for attempt in range(1, ATTEMPTS + 1):
        req = urllib.request.Request(f"{API}?{q}", headers={"User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = read_json(resp)
        except urllib.error.HTTPError as err:
            error = read_json(err)
            if error.get("error_name") != "throttle_violation":
                raise CollectorDataError(f"{label}: HTTP {err.code} {error.get('error_message')}") from err
            wait = re.search(r"available in (\d+) seconds", error.get("error_message", ""))
            wait = int(wait.group(1)) + 1 if wait else 5 * attempt
            if wait > 180:  # the daily quota is spent, not a short pause
                raise QuotaSpent(f"{label}: {error['error_message']}") from err
            time.sleep(wait)
            continue
        if "total" not in data:
            raise CollectorDataError(f"{label}: no total in the response")
        time.sleep(max(1, data.get("backoff", 0)))
        return non_negative_int(data["total"], label)
    raise CollectorDataError(f"{label}: still throttled after {ATTEMPTS} attempts")


def main():
    series, run_date, full = series_args(__doc__, "stackexchange")
    rows, stopped = [], None
    # Newest first: if the quota runs out, the missing months are the oldest
    # ones, and the next run picks them up.
    try:
        for start, end in reversed(pending_months(series, run_date, full)):
            for tool in series["tools"]:
                url = f"https://{tool['host']}/search?q=is%3Aquestion+created%3A{start}..{end}"
                rows.append((tool["name"], start, end, count(tool["site"], start, end), url, 1))
    except QuotaSpent as err:
        stopped = err
    if rows:
        write_rows(series, run_date, rows, merge=True)
    if stopped:
        raise SystemExit(f"{stopped}. Run again after that to measure the remaining months.")


if __name__ == "__main__":
    main()
