#!/usr/bin/env python3
"""
tools/stats/collect-chromestatus.py - weekly means of a Chrome Platform Status
use-counter timeline, written as a run CSV for tools/stats/build.py.

    python3 tools/stats/collect-chromestatus.py --series service-worker-page-loads

No credentials. One request per counter:
https://chromestatus.com/data/timeline/featurepopularity?bucket_id=<id>
Values are day_percentage (a fraction of Chrome page loads) and are stored as a
percentage, averaged over each complete Monday-Sunday week and rounded to
three decimals ("decimals" in the series config overrides that for features
used on very few page loads).

A series reads one counter ("bucket_id" on the series) or several ("bucket_id"
on each tool).
"""

import argparse
import csv
import json
import os
import sys
from datetime import date, datetime, timedelta

from collector_common import UA, fetch_capped, finite_in_range

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CONFIG = os.path.join(ROOT, "tools", "stats", "series.json")
DATA_DIR = os.path.join(ROOT, "static", "data")


def read_timeline(bucket_id):
    """(property_name, {date: day_percentage}) for one use counter."""
    url = f"https://chromestatus.com/data/timeline/featurepopularity?bucket_id={bucket_id}"
    body = fetch_capped(url, headers={"User-Agent": UA})
    # chromestatus prefixes some JSON responses with )]}' to defeat JSON hijacking.
    if body.startswith(")]}'"):
        body = body.split("\n", 1)[1]
    points = json.loads(body)
    if not points:
        sys.exit(f"empty timeline for bucket {bucket_id}")
    by_day = {
        datetime.strptime(p["date"], "%Y-%m-%d").date(): finite_in_range(
            p["day_percentage"], 0, 100, f"chromestatus {bucket_id} {p.get('date')}"
        )
        for p in points
    }
    return points[0].get("property_name"), by_day


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--series", required=True)
    ap.add_argument("--run-date")
    args = ap.parse_args()

    with open(CONFIG, encoding="utf-8") as f:
        config = json.load(f)
    series = next((s for s in config["series"] if s["id"] == args.series), None)
    if not series or series.get("kind") != "chromestatus":
        sys.exit(f"{args.series} is not a chromestatus series")

    run_date = args.run_date or date.today().isoformat()
    # Read every counter before the CSV is opened, so a failed request cannot
    # leave a half-written run behind.
    counters = []
    if "bucket_id" in series:
        name, by_day = read_timeline(series["bucket_id"])
        counters.append((name or series["primary"], series["bucket_id"], by_day))
    else:
        for tool in series["tools"]:
            counters.append((tool["name"], tool["bucket_id"], read_timeline(tool["bucket_id"])[1]))

    epoch = datetime.strptime(series["epoch"], "%Y-%m-%d").date()
    today = date.today()
    out = os.path.join(DATA_DIR, f"{series['file_prefix']}-{run_date}.csv")
    rows = 0
    with open(out, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["tool", "period_start", "period_end", "granularity", "total_count", "url", "samples"])
        for name, bucket_id, by_day in counters:
            cur = epoch
            while cur + timedelta(days=6) < today:
                end = cur + timedelta(days=6)
                days = [by_day[d] for d in (cur + timedelta(days=i) for i in range(7)) if d in by_day]
                if days:
                    mean_pct = round(sum(days) / len(days) * 100, series.get("decimals", 3))
                    w.writerow([name, cur.isoformat(), end.isoformat(), "weekly", mean_pct,
                                f"https://chromestatus.com/metrics/feature/timeline/popularity/{bucket_id}",
                                json.dumps(len(days))])
                    rows += 1
                cur += timedelta(days=7)
    print(f"wrote {rows} weekly rows ({', '.join(c[0] for c in counters)}) to {os.path.relpath(out, ROOT)}")


if __name__ == "__main__":
    main()
