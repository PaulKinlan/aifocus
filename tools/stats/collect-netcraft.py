#!/usr/bin/env python3
"""
tools/stats/collect-netcraft.py - sites, domains and web-facing computers from
Netcraft's monthly Web Server Survey, written as a run CSV for tools/stats/build.py.

    python3 tools/stats/collect-netcraft.py --series site-count

No credentials. One request per month still to measure:
https://www.netcraft.com/blog/<month>-<year>-web-server-survey/
Each survey opens with one sentence that states all three totals; the collector
reads that sentence and fails if it no longer finds it. A survey that has not
been published yet (404) is skipped and picked up by the next run.
"""

import calendar
import html
import re
import urllib.error
from datetime import date

from collector_common import (UA, CollectorDataError, fetch_capped, non_negative_int, pending_months, series_args,
                              write_rows)

SENTENCE = re.compile(r"received responses from ([\d,]+) sites across ([\d,]+) (?:unique )?domains "
                      r"and ([\d,]+) web-facing computers")
FIELDS = ("sites", "domains", "computers")


def parse_survey(page, label):
    text = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", page)))
    m = SENTENCE.search(text)
    if not m:
        raise CollectorDataError(f"netcraft {label}: the sentence with the totals was not found")
    return {k: non_negative_int(v.replace(",", ""), f"netcraft {label} {k}") for k, v in zip(FIELDS, m.groups())}


def main():
    series, run_date, full = series_args(__doc__, "netcraft")
    rows = []
    for start, end in pending_months(series, run_date, full):
        d = date.fromisoformat(start)
        url = f"https://www.netcraft.com/blog/{calendar.month_name[d.month].lower()}-{d.year}-web-server-survey/"
        try:
            page = fetch_capped(url, headers={"User-Agent": UA})
        except urllib.error.HTTPError as err:
            if err.code == 404:
                print(f"  {start[:7]}: not published yet")
                continue
            raise
        totals = parse_survey(page, start[:7])
        rows += [(t["name"], start, end, totals[t["field"]], url, 1) for t in series["tools"]]
    write_rows(series, run_date, rows)


if __name__ == "__main__":
    main()
