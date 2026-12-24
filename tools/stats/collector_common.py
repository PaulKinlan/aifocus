"""Shared guards for the stats collectors (aifocus-waix).

The collectors parse third-party responses into numbers that build.py merges
into the published /stats/ document, so the failure mode to prevent is a
silently wrong published statistic. Two guards, both fail-loud:

- fetch_capped()/fetch_json_capped(): read at most MAX_RESPONSE_BYTES and
  refuse longer bodies instead of parsing a truncated or hostile payload.
- finite_in_range()/non_negative_int(): every number written to a CSV must be
  finite and inside the metric's plausible range, so a broken feed, a layout
  change or a NaN smuggled through JSON fails the run instead of becoming a
  row.

These are developer-run tools outside the deploy path (THREAT_MODEL section 1),
so the guards deliberately raise CollectorDataError / SystemExit rather than
falling back to anything.
"""

import argparse
import calendar
import csv
import glob
import json
import math
import os
import urllib.request
from datetime import date, timedelta

# The largest real response body measured across the five collectors is well
# under 1 MiB (the chromestatus timeline is the biggest); a body over the cap
# is a broken or hostile feed, not a bigger table.
MAX_RESPONSE_BYTES = 1 << 20

UA = "aifoc.us-stats/1 (+https://aifoc.us/stats/)"


class CollectorDataError(Exception):
    """A response was over-long or a parsed value failed its range check."""


def fetch_capped(url, *, headers=None, timeout=60, max_bytes=MAX_RESPONSE_BYTES):
    """GET url and return the decoded body, refusing bodies over max_bytes."""
    req = urllib.request.Request(url, headers=headers or {"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = resp.read(max_bytes + 1)
    if len(body) > max_bytes:
        raise CollectorDataError(f"response from {url} exceeds {max_bytes} bytes; refusing to parse")
    return body.decode("utf-8", "replace")


def fetch_json_capped(url, *, headers=None, timeout=60, max_bytes=MAX_RESPONSE_BYTES):
    """fetch_capped() + json.loads. Note: json.loads accepts NaN/Infinity
    literals that strict JSON forbids, so values from this still need
    finite_in_range()/non_negative_int() before they reach a CSV."""
    return json.loads(fetch_capped(url, headers=headers, timeout=timeout, max_bytes=max_bytes))


def finite_in_range(value, low, high, label):
    """Return float(value) if it is finite and within [low, high] (high may be
    None for an unbounded upper limit); raise CollectorDataError otherwise.
    Every data error - non-numeric text included - comes back as
    CollectorDataError, so callers only ever catch one exception type."""
    if isinstance(value, bool):
        raise CollectorDataError(f"{label}: not a number: {value!r}")
    try:
        v = float(value)
    except (TypeError, ValueError) as err:
        raise CollectorDataError(f"{label}: not a number: {value!r}") from err
    if not math.isfinite(v):
        raise CollectorDataError(f"{label}: not a finite number: {value!r}")
    if v < low or (high is not None and v > high):
        raise CollectorDataError(f"{label}: {v} outside the plausible range [{low}, {high or 'unbounded'}]")
    return v


def non_negative_int(value, label):
    """Return int(value) if it is a finite number >= 0; raise otherwise."""
    return int(finite_in_range(value, 0, None, label))


# --- the parts every collector's main() repeats ------------------------------

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CONFIG = os.path.join(ROOT, "tools", "stats", "series.json")
DATA_DIR = os.path.join(ROOT, "static", "data")
CSV_HEADER = ["tool", "period_start", "period_end", "granularity", "total_count", "url", "samples"]


def series_args(doc, kind, argv=None):
    """Parse --series/--run-date/--full and return (series, run_date, full)."""
    ap = argparse.ArgumentParser(description=doc, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--series", required=True)
    ap.add_argument("--run-date", help="date stamp for the output CSV (default today)")
    ap.add_argument("--full", action="store_true", help="measure every period again, not just missing ones")
    args = ap.parse_args(argv)
    with open(CONFIG, encoding="utf-8") as f:
        series = next((s for s in json.load(f)["series"] if s["id"] == args.series), None)
    if not series or series.get("kind") != kind:
        raise SystemExit(f"{args.series} is not a {kind} series")
    return series, args.run_date or date.today().isoformat(), args.full


def months(epoch, run_date):
    """[(first day, last day)] of every calendar month that ended before run_date."""
    until = date.fromisoformat(run_date)
    cur = date.fromisoformat(epoch).replace(day=1)
    out = []
    while True:
        end = cur.replace(day=calendar.monthrange(cur.year, cur.month)[1])
        if end >= until:
            return out
        out.append((cur.isoformat(), end.isoformat()))
        cur = end + timedelta(days=1)


def pending_months(series, run_date, full=False):
    """The months still to measure: those no earlier run holds, plus the last
    `resample` again, because most sources keep settling for a while."""
    every = months(series["epoch"], run_date)
    if full:
        return every
    have = set()
    for path in glob.glob(os.path.join(DATA_DIR, series["file_prefix"] + "-*.csv")):
        with open(path, encoding="utf-8", newline="") as f:
            have |= {row["period_start"] for row in csv.DictReader(f)}
    recent = every[-series["resample"]:] if series.get("resample") else []
    return [m for m in every if m[0] not in have or m in recent]


def write_rows(series, run_date, rows, merge=False):
    """Write one run CSV. rows: (tool, start, end, value, url, samples).

    merge keeps the rows an earlier run on the same date wrote for other tools
    and periods, for a source that has to be measured over several runs.

    No rows means the source changed or nothing was measured: fail, so that an
    empty file never stands in for a measurement.
    """
    if not rows:
        raise CollectorDataError(f"{series['id']}: the source returned no usable rows")
    out = os.path.join(DATA_DIR, f"{series['file_prefix']}-{run_date}.csv")
    lines = {}
    if merge and os.path.exists(out):
        with open(out, encoding="utf-8", newline="") as f:
            lines = {(r["tool"], r["period_start"]): [r[h] for h in CSV_HEADER] for r in csv.DictReader(f)}
    for tool, start, end, value, url, samples in rows:
        lines[(tool, start)] = [tool, start, end, series["granularity"], value, url, samples]
    with open(out, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(CSV_HEADER)
        w.writerows(sorted(lines.values(), key=lambda r: r[1]) if merge else lines.values())
    print(f"wrote {len(rows)} rows ({series['id']}) to static/data/{os.path.basename(out)}")
