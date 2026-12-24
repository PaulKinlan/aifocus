#!/usr/bin/env python3
"""
tools/stats/collect-nextjs-evals.py - first-attempt pass rate of each coding
agent on Vercel's Next.js evals, written as a run CSV for tools/stats/build.py.

    python3 tools/stats/collect-nextjs-evals.py --series nextjs-evals

No credentials. One request, for the Markdown version of the results page:
https://nextjs.org/evals.md
The page only holds the current results, so each run is a snapshot dated with
the page's own "Last updated" date and history starts with the first run. The
Next.js version and the 95% range go in the samples column.
"""

import re
from datetime import datetime

from collector_common import UA, CollectorDataError, fetch_capped, finite_in_range, series_args, write_rows

URL = "https://nextjs.org/evals"


def parse_evals(text):
    """(date, [(name, pass rate, note)]) from the page's first model table."""
    updated = re.search(r"\*\*Last updated:\*\* (\w+ \d{1,2}, \d{4})", text)
    section = re.search(r"^## Models on (Next\.js [\d.]+)$(.*?)(?=^## )", text, re.M | re.S)
    if not updated or not section:
        raise CollectorDataError("nextjs evals: the date or the model table was not found")
    rows = []
    for line in section.group(2).splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        m = re.fullmatch(r"([\d.]+)% \((\d+%–\d+%)\)", cells[2]) if len(cells) > 2 else None
        if m and not cells[0].startswith("All "):
            rows.append((f"{cells[0]} ({cells[1]})", finite_in_range(m.group(1), 0, 100, f"nextjs evals {cells[0]}"),
                         f"{section.group(1)}, 95% range {m.group(2)}"))
    if not rows:
        raise CollectorDataError("nextjs evals: no pass rates in the model table")
    return datetime.strptime(updated.group(1), "%B %d, %Y").date().isoformat(), rows


def main():
    series, run_date, _ = series_args(__doc__, "nextjs-evals")
    day, rows = parse_evals(fetch_capped(f"{URL}.md", headers={"User-Agent": UA}))
    write_rows(series, run_date, [(name, day, day, rate, URL, note) for name, rate, note in rows])


if __name__ == "__main__":
    main()
