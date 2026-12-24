#!/usr/bin/env python3
"""
tools/stats/collect-npm.py - monthly npm downloads per package, written as a run
CSV for tools/stats/build.py.

    python3 tools/stats/collect-npm.py --series npm-agent-packages

No credentials. One request per package and calendar year:
https://api.npmjs.org/downloads/range/<from>:<to>/<package>
Daily counts are added up per complete month, from the first month with any
downloads. "samples" is the number of days that had a count: npm occasionally
publishes a day as zero, which lowers that month.
"""

import json
import time
from collections import defaultdict
from datetime import date

from collector_common import UA, CollectorDataError, fetch_capped, months, non_negative_int, series_args, write_rows


def monthly(package, wanted, fetch=fetch_capped):
    """{month start: (downloads, days counted)} for the wanted (start, end) months."""
    totals, days = defaultdict(int), defaultdict(int)
    for year in sorted({s[:4] for s, _ in wanted}):
        in_year = [m for m in wanted if m[0][:4] == year]
        url = f"https://api.npmjs.org/downloads/range/{in_year[0][0]}:{in_year[-1][1]}/{package}"
        data = json.loads(fetch(url, headers={"User-Agent": UA}))
        if data.get("package") != package or "downloads" not in data:
            raise CollectorDataError(f"npm {package} {year}: unexpected response")
        for d in data["downloads"]:
            n = non_negative_int(d["downloads"], f"npm {package} {d.get('day')}")
            key = date.fromisoformat(d["day"]).replace(day=1).isoformat()
            totals[key] += n
            days[key] += n > 0
        time.sleep(0.5)
    return {k: (totals[k], days[k]) for k in totals}


def main():
    series, run_date, _ = series_args(__doc__, "npm")
    wanted = months(series["epoch"], run_date)
    rows = []
    for tool in series["tools"]:
        got = monthly(tool["package"], wanted)
        started = False
        for start, end in wanted:
            total, counted = got.get(start, (0, 0))
            started = started or total > 0
            if started:
                rows.append((tool["name"], start, end, total, f"https://www.npmjs.com/package/{tool['package']}", counted))
    write_rows(series, run_date, rows)


if __name__ == "__main__":
    main()
