#!/usr/bin/env python3
"""
tools/stats/collect-arena.py - the best web development score per lab at the end
of each month, from Arena's open leaderboard data, written as a run CSV for
tools/stats/build.py.

    python3 tools/stats/collect-arena.py --series arena-webdev

No credentials. Arena publishes every leaderboard as a dataset (CC BY 4.0):
https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset
Two requests per month to the dataset's query service: the last leaderboard
published in the month, then its "overall" rows. Each tool is a filter on those
rows: "organizations" (a list), "open": true (any license but Proprietary) or
neither (all models). The model behind each figure goes in the samples column.
"""

import json
import time
import urllib.error
import urllib.parse

from collector_common import (UA, CollectorDataError, fetch_json_capped, finite_in_range, pending_months, series_args,
                              write_rows)

DATASET = "lmarena-ai/leaderboard-dataset"
PAGE = f"https://huggingface.co/datasets/{DATASET}"
PAGE_SIZE = 100
ATTEMPTS = 8


def query(config, where, orderby, length, offset=0):
    q = urllib.parse.urlencode({"dataset": DATASET, "config": config, "split": "full", "where": where,
                                "orderby": orderby, "length": length, "offset": offset})
    for attempt in range(1, ATTEMPTS + 1):
        try:
            data = fetch_json_capped(f"https://datasets-server.huggingface.co/filter?{q}", headers={"User-Agent": UA},
                                     timeout=20)
            return [r["row"] for r in data["rows"]], data["num_rows_total"]
        except (urllib.error.URLError, TimeoutError) as err:
            # The first request for a filter often hangs or answers 5xx while the
            # service loads its index, and the same request then returns at once.
            if getattr(err, "code", 503) not in (429, 500, 502, 503, 504) or attempt == ATTEMPTS:
                raise
            time.sleep(2 * attempt)


def leaderboard(config, start, end):
    """The overall rows of the last leaderboard published from start to end."""
    published = '"leaderboard_publish_date"'
    last, _ = query(config, f"\"category\"='overall' AND {published}>='{start}' AND {published}<='{end}'",
                    f"{published} DESC", 1)
    if not last:
        return []
    day = last[0]["leaderboard_publish_date"]
    rows, total = [], 1
    while len(rows) < total:
        page, total = query(config, f"\"category\"='overall' AND {published}='{day}'", '"rank"', PAGE_SIZE, len(rows))
        if not page:
            raise CollectorDataError(f"arena {config} {day}: {len(rows)} of {total} rows returned")
        rows += page
    return rows


def best(rows, tool):
    pool = [r for r in rows
            if (not tool.get("organizations") or r["organization"] in tool["organizations"])
            and (not tool.get("open") or r["license"].lower() != "proprietary")]
    return max(pool, key=lambda r: r["rating"], default=None)


def main():
    series, run_date, full = series_args(__doc__, "arena")
    out = []
    for start, end in pending_months(series, run_date, full):
        rows = leaderboard(series["config"], start, end)
        for tool in series["tools"]:
            top = best(rows, tool)
            if top:
                rating = finite_in_range(top["rating"], 0, 5000, f"arena {start[:7]} {tool['name']}")
                out.append((tool["name"], start, end, round(rating), PAGE,
                            f"{top['model_name']} on {top['leaderboard_publish_date']}"))
    write_rows(series, run_date, out)


if __name__ == "__main__":
    main()
