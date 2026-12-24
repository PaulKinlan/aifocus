#!/usr/bin/env python3
"""
tools/stats/report.py - the monthly stats report: analysis, charts and frozen data.

    python3 tools/stats/report.py facts                 # what moved, and whether it beats the noise
    python3 tools/stats/report.py build 2026-12-23      # freeze the data and draw the charts
    python3 tools/stats/report.py build 2026-12-23 --refreeze   # ...again, from today's data
    python3 tools/stats/report.py check                 # exit 1 if a chart no longer matches its data

A report is three things:
  content/stats/<date>.md             the words, with {{< stats-chart "id" >}} where a chart goes
  tools/stats/reports/<date>.json     which charts to draw, from which series (written by hand)
  data/statsreports/<date>.json       the numbers those charts use, frozen when first built, so a
                                      later revision of a source cannot change a published report

"build" writes the frozen numbers, then draws each chart three times from them:
wide and narrow SVGs for the page (assets/stats-reports/<date>/) and an email
version, which tools/stats/render-png.mjs turns into the PNG used by RSS and
the newsletter (email clients do not show SVG).
"""

import argparse
import csv
import glob
import hashlib
import html
import json
import math
import os
import statistics
import sys
from datetime import date, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build  # noqa: E402

ROOT = build.ROOT
SPEC_DIR = os.path.join(ROOT, "tools", "stats", "reports")
FROZEN_DIR = os.path.join(ROOT, "data", "statsreports")
SVG_DIR = os.path.join(ROOT, "assets", "stats-reports")
MODEL_GAP = os.path.join(ROOT, "static", "model-gap.json")
MODEL_DROPS = os.path.join(ROOT, "static", "model-drops.tsv")

# --- numbers ----------------------------------------------------------------

# A weekly figure is read as the mean of four complete weeks, and compared with
# the four weeks a quarter (13 weeks) earlier. One week against another is
# mostly noise: identical GitHub searches differ by 10% or more.
AVG_WEEKS = 4
QUARTER_WEEKS = 13
QUARTER_MONTHS = 3
NOISE_STEPS = 26


def complete_points(config, ref, as_of=None):
    """[(period_start, value)] of complete periods for "<series id>/<tool name>"."""
    series_id, _, tool = ref.partition("/")
    series = next((s for s in config["series"] if s["id"] == series_id), None)
    if series is None:
        raise ValueError(f"unknown series in {ref!r}")
    points, _ = build.load_series(series, as_of)
    if tool not in points:
        raise ValueError(f"unknown tool in {ref!r}")
    rows = [(s, p["v"]) for s, p in sorted(points[tool].items()) if not p["partial"]]
    return rows, series["granularity"]


def rolling(rows, n):
    """Trailing mean of n periods; the first n-1 periods have no value."""
    return [(rows[i][0], statistics.fmean(v for _, v in rows[i - n + 1:i + 1])) for i in range(n - 1, len(rows))]


def wobble(values, resolution=0.0):
    """Typical size of an ordinary period-to-period change, as a fraction.

    A robust spread (scaled median absolute deviation) of the log changes, taken
    around their median so steady growth is not counted as noise. The floor is
    the source's own rounding, or 1%.
    """
    tail = [v for v in values[-NOISE_STEPS - 1:] if v > 0]
    steps = [math.log(b / a) for a, b in zip(tail, tail[1:])]
    if len(steps) < 6:
        return None
    mid = statistics.median(steps)
    spread = 1.4826 * statistics.median(abs(x - mid) for x in steps)
    return max(math.exp(spread) - 1, resolution / tail[-1], 0.01)


def compare(rows, granularity, resolution=0.0, skip=()):
    """Now against a quarter ago, with the verdict on whether it beats the noise.

    skip lists period starts to leave out of the averages: a one-off count far
    from its neighbours would otherwise decide the comparison by itself.
    """
    weekly = granularity == "weekly"
    n, back = (AVG_WEEKS, QUARTER_WEEKS) if weekly else (1, QUARTER_MONTHS)
    values = [v for _, v in rows]
    if len(values) < n + back:
        return None
    now = statistics.fmean(v for s, v in rows[-n:] if s not in skip)
    then = statistics.fmean(v for s, v in rows[-n - back:-back] if s not in skip)
    noise = wobble(values, resolution)
    ratio = now / then if then else None
    verdict = "unclear"
    if ratio and noise is not None:
        verdict = "flat" if abs(math.log(ratio)) <= math.log1p(noise) else ("up" if ratio > 1 else "down")
    return {"now": now, "then": then, "ratio": ratio, "noise": noise, "verdict": verdict,
            "last_period": rows[-1][0]}


# --- freezing a spec into numbers -------------------------------------------

def resolve_line(config, line, as_of=None):
    rows, _ = complete_points(config, line["ref"], as_of)
    if line.get("avg"):
        rows = rolling(rows, line["avg"])
    if line.get("index_at"):
        base = dict(rows)[line["index_at"]]
        rows = [(s, 100 * v / base) for s, v in rows]
    if line.get("change_from"):
        base = dict(rows)[line["change_from"]]
        rows = [(s, v - base) for s, v in rows]
    if line.get("from"):
        rows = [r for r in rows if r[0] >= line["from"]]
    return {"label": line["label"], "tone": line["tone"], "points": [[s, round(v, 3)] for s, v in rows]}


def launch_gap(chart, as_of):
    """Chrome features each model's training data misses: already on its release day, and since."""
    with open(MODEL_GAP, encoding="utf-8") as f:
        gap = json.load(f)
    with open(MODEL_DROPS, encoding="utf-8") as f:
        released = {r["model"]: r["date"] for r in csv.DictReader(f, delimiter="\t")}
    cutoffs = {m["model"]: m["cutoff"] for m in gap["models"]}
    # ChromeStatus lists change after a release; "features_then" keeps the count of the day
    then = chart.get("features_then", {})
    milestones = [(m["date"], then.get(str(m["m"]), len(m["features"]))) for m in gap["chromeMilestones"]]

    def shipped(after, until):
        return sum(n for d, n in milestones if after < d <= until)

    rows = []
    for name in chart["models"]:
        cutoff, launch = cutoffs[name], released[name]
        rows.append({"label": name, "cutoff": cutoff, "released": launch,
                     "days": (date.fromisoformat(launch) - date.fromisoformat(cutoff)).days,
                     "values": [shipped(cutoff, launch), shipped(launch, as_of or date.today().isoformat())]})
    return sorted(rows, key=lambda r: r["values"][0])


def freeze_chart(config, chart, as_of=None):
    out = {k: v for k, v in chart.items() if k not in ("lines", "rows", "from", "models", "features_then")}
    if chart["type"] == "lines":
        out["lines"] = [resolve_line(config, line, as_of) for line in chart["lines"]]
    elif chart["type"] == "ranges":
        rows = []
        for row in chart["rows"]:
            points, granularity = complete_points(config, row["ref"], as_of)
            if "then" in row:
                # two named periods, for a comparison other than the last quarter
                values = dict(points)
                rows.append({"label": row["label"], "then": values[row["then"]], "now": values[row["now"]]})
                continue
            c = compare(points, granularity, skip=row.get("skip", ()))
            rows.append({"label": row["label"], "then": round(c["then"]), "now": round(c["now"]), "verdict": c["verdict"]})
        out["rows"] = sorted(rows, key=lambda r: -r["now"])
    elif chart["type"] == "changes":
        out["rows"] = []
        for row in chart["rows"]:
            values = dict(complete_points(config, row["ref"], as_of)[0])
            out["rows"].append({"label": row["label"], "then": values[row["then"]], "now": values[row["now"]],
                                "values": [round(100 * (values[row["now"]] / values[row["then"]] - 1), 1)]})
    elif chart["type"] == "launch-gap":
        out["rows"] = launch_gap(chart, as_of)
    elif chart["type"] == "releases":
        with open(MODEL_GAP, encoding="utf-8") as f:
            milestones = json.load(f)["chromeMilestones"]
        out["bars"] = [{"label": f"Chrome {m['m']}", "date": m["date"], "value": len(m["features"])}
                       for m in sorted(milestones, key=lambda m: m["date"]) if m["date"] >= chart["from"]]
    else:
        raise ValueError(f"unknown chart type {chart['type']!r}")
    return out


def freeze(config, spec, run_date):
    as_of = spec.get("as_of")
    table = []
    for row in spec.get("table", []):
        points, granularity = complete_points(config, row["ref"], as_of)
        c = compare(points, granularity, row.get("resolution", 0.0), row.get("skip", ()))
        spark = [v for _, v in (rolling(points, AVG_WEEKS) if granularity == "weekly" else points)][-26 if granularity == "weekly" else -13:]
        table.append({
            "group": row["group"], "label": row["label"], "format": row.get("format"), "series": row["ref"].split("/")[0],
            "unit": row["unit"], "now": round(c["now"], 3), "then": round(c["then"], 3),
            "change_pct": round(100 * (c["ratio"] - 1), 1), "wobble_pct": round(100 * c["noise"], 1),
            "verdict": c["verdict"], "spark": sparkline(spark),
            "now_text": build.fmt_value(c["now"], row.get("format")),
            "change_text": change_text(c, row.get("format")),
        })
    return {"date": run_date, "charts": {cid: freeze_chart(config, c, as_of) for cid, c in spec["charts"].items()}, "table": table}


def change_text(c, value_format):
    if value_format == "percent":
        diff = c["now"] - c["then"]
        return f"{'+' if diff >= 0 else '−'}{abs(diff):.1f} pts"
    if c["ratio"] >= 2:
        return f"{c['ratio']:.1f}×"
    pct = 100 * (c["ratio"] - 1)
    return f"{'+' if pct >= 0 else '−'}{abs(pct):.0f}%"


def sparkline(values, w=84, h=22):
    lo, hi = min(values), max(values)
    span = (hi - lo) or 1
    return " ".join(f"{2 + i * (w - 4) / (len(values) - 1):.1f},{h - 3 - (v - lo) / span * (h - 6):.1f}" for i, v in enumerate(values))


# --- drawing ----------------------------------------------------------------

# Colours are custom properties so one SVG serves light and dark; the PNG
# renderer supplies the light values. "accent" is what the chart is about,
# "second" the one thing it is compared with, "muted" is context.
SIZES = {
    "wide": {"w": 680, "h": 330, "font": 13, "right": 132},
    "narrow": {"w": 340, "h": 290, "font": 12, "right": 94},
    "email": {"w": 480, "h": 300, "font": 14, "right": 116},
}


def esc(text):
    return html.escape(str(text), quote=True)


def text(x, y, s, *, anchor="start", tone="ink", weight=None, size=None):
    extra = (f' font-weight="{weight}"' if weight else "") + (f' font-size="{size}"' if size else "")
    return f'<text x="{x:.1f}" y="{y:.1f}" text-anchor="{anchor}" fill="var(--sr-{tone})"{extra}>{esc(s)}</text>'


def ticks(lo, hi, count=4):
    rough = (hi - lo) / count
    power = 10 ** math.floor(math.log10(rough))
    step = next(m * power for m in (1, 2, 2.5, 5, 10) if m * power >= rough)
    first = math.ceil(lo / step - 1e-9)
    return [round(i * step, 10) for i in range(first, math.floor(hi / step + 1e-9) + 1)]


def fmt(v, kind):
    if kind == "points":
        return "0" if v == 0 else f"{'+' if v > 0 else '−'}{abs(v):g}"
    if kind == "index":
        return f"{v:.0f}"
    if kind == "rate":
        return f"{v:.1f}".removesuffix(".0")
    if v == 0:
        return "0"
    a = abs(v)
    for size, suffix in ((1e12, "T"), (1e9, "B"), (1e6, "M"), (1e3, "K")):
        if a >= size:
            return f"{v / size:.3g}{suffix}"
    return f"{v:g}"


def month_ticks(start, end, most):
    months = []
    y, m = start.year, start.month
    while date(y, m, 1) <= end:
        if date(y, m, 1) >= start:
            months.append(date(y, m, 1))
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    every = math.ceil(len(months) / most)
    return months[::every]


class Canvas:
    def __init__(self, size, height=None):
        s = SIZES[size]
        self.size, self.w, self.h, self.font = size, s["w"], height or s["h"], s["font"]
        self.parts = []

    def add(self, *parts):
        self.parts.extend(parts)

    def hits(self, areas):
        """Invisible hover targets, larger than the marks, read by assets/js/stats-report.js."""
        if self.size == "email":
            return
        for x, y, w, h, guide, lines in areas:
            self.add(f'<rect class="sr-hit" x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" fill="transparent" '
                     f'data-x="{guide:.1f}" data-tip="{esc("|".join(lines))}"/>')

    def svg(self, chart):
        return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" role="img" '
                f'aria-label="{esc(chart["alt"])}" font-size="{self.font}">' + "".join(self.parts) + "</svg>\n")


def time_axis(c, x, start, end, left, right, bottom):
    previous_year = None
    for d in month_ticks(start, end, 7 if c.size == "wide" else 5):
        px = x(d)
        if px > right - 8:
            continue
        year = d.year != previous_year
        previous_year = d.year
        c.add(text(px, bottom + c.font + 6, d.strftime("%b"), anchor="middle", tone="soft"))
        if year:
            c.add(text(px, bottom + 2 * c.font + 9, d.year, anchor="middle", tone="soft"))


def draw_lines(chart, size):
    c = Canvas(size)
    lines = chart["lines"]
    dates = [date.fromisoformat(s) for line in lines for s, _ in line["points"]]
    values = [v for line in lines for _, v in line["points"]]
    start, end = min(dates), max(dates)
    lo, hi = min(0, min(values)), max(0, max(values))
    hi += (hi - lo) * 0.04
    if lo < 0:
        lo -= (hi - lo) * 0.04
    wide_labels = any(len(fmt(t, chart["unit"])) > 3 for t in ticks(lo, hi))
    left, right, top, bottom = (3.7 if wide_labels else 3.1) * c.font, c.w - SIZES[size]["right"], c.font + 4, c.h - 2 * c.font - 16

    def x(d):
        return left + (d - start).days / (end - start).days * (right - left)

    def y(v):
        return bottom - (v - lo) / (hi - lo) * (bottom - top)

    for t in ticks(lo, hi):
        c.add(f'<line x1="{left:.1f}" x2="{right}" y1="{y(t):.1f}" y2="{y(t):.1f}" stroke="var(--sr-{"axis" if t == 0 else "grid"})"/>',
              text(left - 7, y(t) + c.font * 0.35, fmt(t, chart["unit"]), anchor="end", tone="soft"))
    if chart.get("mark"):
        mark = date.fromisoformat(chart["mark"]["date"])
        c.add(f'<line x1="{x(mark):.1f}" x2="{x(mark):.1f}" y1="{top}" y2="{bottom:.1f}" stroke="var(--sr-soft)" stroke-width="1.5" stroke-dasharray="6 4"/>',
              text(x(mark) - 7, top + c.font, chart["mark"]["label"], anchor="end", tone="soft"))
    time_axis(c, x, start, end, left, right, bottom if lo == 0 else y(lo))
    # context first, the subject of the chart last, so it is drawn on top
    order = {"muted": 0, "second": 1, "accent": 2}
    for line in sorted(lines, key=lambda l: order[l["tone"]]):
        path = " ".join(f"{x(date.fromisoformat(s)):.1f},{y(v):.1f}" for s, v in line["points"])
        c.add(f'<polyline points="{path}" fill="none" stroke="var(--sr-{line["tone"]})" stroke-width="{2 if line["tone"] == "muted" else 2.75}" stroke-linejoin="round" stroke-linecap="round"/>')
    # end labels, pushed apart just enough not to touch
    step = 2 * c.font + 9
    ends = sorted(({"line": l, "y": y(l["points"][-1][1])} for l in lines), key=lambda e: e["y"])
    for i, e in enumerate(ends):
        e["ly"] = max(e["y"], ends[i - 1]["ly"] + step if i else 0)
    overflow = ends[-1]["ly"] + c.font - (c.h - 4)
    if overflow > 0:
        for e in ends:
            e["ly"] -= overflow
    for e in ends:
        line, last = e["line"], e["line"]["points"][-1]
        px = x(date.fromisoformat(last[0]))
        c.add(f'<circle cx="{px:.1f}" cy="{e["y"]:.1f}" r="4.5" fill="var(--sr-{line["tone"]})" stroke="var(--sr-bg)" stroke-width="2"/>',
              text(px + 11, e["ly"] - 1, fmt(round(last[1], 1) if chart["unit"] == "points" else last[1], chart["unit"]), weight=700, size=c.font + 3),
              text(px + 11, e["ly"] + c.font + 1, line["label"], tone="soft"))
    # one hover column per period, listing every line's value
    days = sorted(set(dates))
    columns = [x(d) for d in days]
    areas = []
    for i, (d, px) in enumerate(zip(days, columns)):
        x0 = (columns[i - 1] + px) / 2 if i else px
        x1 = (columns[i + 1] + px) / 2 if i + 1 < len(columns) else px + 10
        tip = [chart["period"].format(d=d, end=d + timedelta(days=6))]
        for line in lines:
            value = dict(map(tuple, line["points"])).get(d.isoformat())
            if value is not None:
                tip.append(f"{line['label']}: {fmt(round(value, 1) if chart['unit'] == 'points' else value, chart['unit'])}")
        areas.append((x0, top, x1 - x0, bottom - top, px, tip))
    c.hits(areas)
    return c.svg(chart)


def draw_ranges(chart, size):
    rows = chart["rows"]
    font = SIZES[size]["font"]
    pitch = 3.3 * font
    c = Canvas(size, round(len(rows) * pitch + 5.2 * font))
    stacked = size != "wide"
    left = 12 if stacked else 150
    right = c.w - (5.2 * font)
    top = 1.8 * font
    bottom = top + len(rows) * pitch
    lo = 10 ** math.floor(math.log10(min(min(r["then"], r["now"]) for r in rows)))
    hi = 10 ** math.ceil(math.log10(max(max(r["then"], r["now"]) for r in rows)))
    if max(r["now"] for r in rows) < hi / 5:
        hi /= 5
    linear = chart.get("scale") == "linear"
    if linear:
        lo, hi = 0, max(max(r["then"], r["now"]) for r in rows) * 1.05

    def x(v):
        return left + (v / hi if linear else math.log(v / lo) / math.log(hi / lo)) * (right - left)

    grid = ticks(0, hi) if linear else []
    t = lo
    while not linear and t <= hi:
        grid.append(t)
        t *= 10
    for t in grid:
        c.add(f'<line x1="{x(t):.1f}" x2="{x(t):.1f}" y1="{top}" y2="{bottom:.1f}" stroke="var(--sr-grid)"/>',
              text(x(t), bottom + font + 5, fmt(t, "count"), anchor="middle" if t > lo or not stacked else "start", tone="soft"))
    c.add(text(left, bottom + 2 * font + 11, chart["axis"], tone="soft"))
    c.add(text(c.w - 2, top - 8, "change", anchor="end", tone="soft"))
    hits, per = [], chart.get("per", "a week")
    for i, r in enumerate(rows):
        cy = top + i * pitch + pitch * (0.72 if stacked else 0.5)
        tone = "accent" if (r["now"] < r["then"]) == (chart.get("subject") == "down") else "second"
        ratio = r["now"] / r["then"]
        if abs(ratio - 1) < 0.1:
            tone = "muted"
        a, b = x(r["then"]), x(r["now"])
        if stacked:
            # the name sits above its own line, on the side the marks are not
            c.add(f'<rect x="{left}" y="{cy - 2.15 * font:.1f}" width="{len(r["label"]) * font * 0.56:.0f}" height="{font * 1.25:.1f}" fill="var(--sr-bg)"/>',
                  text(left, cy - 1.15 * font, r["label"], weight=600))
        else:
            c.add(text(left - 14, cy + font * 0.35, r["label"], anchor="end", weight=600))
        c.add(f'<line x1="{a:.1f}" x2="{b:.1f}" y1="{cy:.1f}" y2="{cy:.1f}" stroke="var(--sr-{tone})" stroke-width="3" stroke-opacity=".45"/>',
              f'<circle cx="{a:.1f}" cy="{cy:.1f}" r="4.5" fill="var(--sr-bg)" stroke="var(--sr-{tone})" stroke-width="2"/>',
              f'<circle cx="{b:.1f}" cy="{cy:.1f}" r="6" fill="var(--sr-{tone})" stroke="var(--sr-bg)" stroke-width="2"/>')
        label = "0%" if ratio == 1 else f"{ratio:.1f}×" if ratio >= 1.5 else f"{'+' if ratio >= 1 else '−'}{abs(ratio - 1) * 100:.0f}%"
        c.add(text(c.w - 2, cy + font * 0.35, label, anchor="end", weight=700, size=font + 2))
        hits.append((0, top + i * pitch, c.w, pitch, b, [r["label"], f"then {r['then']:,} {per}", f"now {r['now']:,} {per}"]))
    c.hits(hits)
    return c.svg(chart)


def draw_releases(chart, size):
    c = Canvas(size, 250 if size == "wide" else 240)
    bars = chart["bars"]
    split = chart["split"]
    dates = [date.fromisoformat(b["date"]) for b in bars]
    start, end = min(dates) - timedelta(days=9), max(dates) + timedelta(days=9)
    left, right, top, bottom = 2.4 * c.font, c.w - 6, 2.6 * c.font, c.h - 2 * c.font - 16
    hi = max(b["value"] for b in bars)

    def x(d):
        return left + (d - start).days / (end - start).days * (right - left)

    def y(v):
        return bottom - v / hi * (bottom - top)

    for t in ticks(0, hi, 4):
        if t:
            c.add(f'<line x1="{left:.1f}" x2="{right}" y1="{y(t):.1f}" y2="{y(t):.1f}" stroke="var(--sr-grid)"/>')
        c.add(text(left - 7, y(t) + c.font * 0.35, f"{t:g}", anchor="end", tone="soft"))
    gap = min((b - a).days for a, b in zip(dates, dates[1:]))
    width = min(22, x(start + timedelta(days=gap)) - left - 2)
    for b, d in zip(bars, dates):
        tone = "accent" if b["date"] >= split["date"] else "muted"
        px, py, r = x(d) - width / 2, y(b["value"]), min(4, width / 2)
        c.add(f'<path d="M{px:.1f} {bottom:.1f}V{py + r:.1f}q0 {-r:.1f} {r:.1f} {-r:.1f}h{width - 2 * r:.1f}q{r:.1f} 0 {r:.1f} {r:.1f}V{bottom:.1f}z" fill="var(--sr-{tone})"/>')
    after = next(i for i, b in enumerate(bars) if b["date"] >= split["date"])
    edge = (x(dates[after - 1]) + x(dates[after])) / 2
    c.add(text(left, c.font, split["before"], tone="soft"), text(right, c.font, split["after"], anchor="end", weight=600))
    c.add(f'<line x1="{edge:.1f}" x2="{edge:.1f}" y1="{top - 6:.1f}" y2="{bottom:.1f}" stroke="var(--sr-soft)" stroke-width="1.5" stroke-dasharray="6 4"/>')
    c.add(f'<line x1="{left:.1f}" x2="{right}" y1="{bottom}" y2="{bottom}" stroke="var(--sr-axis)"/>')
    time_axis(c, x, start, end, left, right, bottom)
    c.hits([(x(d) - 9, 0, 18, bottom, x(d), [d.strftime("%-d %B %Y"), f"{b['label']}: {b['value']} features"]) for b, d in zip(bars, dates)])
    return c.svg(chart)


def draw_bars(chart, size):
    """Horizontal bars: one signed change per row, or segments that add up."""
    rows = chart["rows"]
    font = SIZES[size]["font"]
    change = chart["type"] == "changes"
    stacked = size != "wide"
    keys = [] if change else chart["segments"]
    pitch = (3.1 if stacked else 2.3) * font
    top = 1.8 * font if keys else 4
    c = Canvas(size, round(top + len(rows) * pitch + 6))
    thick = 1.15 * font
    left, right = (2 if stacked else 205), c.w - (6 if keys else 4.6) * font
    totals = [sum(r["values"]) for r in rows]
    lo, hi = min(0, *totals), max(0, *totals)
    if lo < 0:
        left += 3.8 * font

    def x(v):
        return left + (v - lo) / (hi - lo) * (right - left)

    def label(v):
        return f"{'+' if v > 0 else '−' if v < 0 else ''}{abs(v):.0f}%" if change else f"{v:g}"

    tones = ["accent", "muted"]
    kx = 2 if stacked else left
    for key, tone in zip(keys, tones):
        c.add(f'<rect x="{kx:.1f}" y="{font * 0.25:.1f}" width="{font * 0.8:.1f}" height="{font * 0.8:.1f}" rx="2" fill="var(--sr-{tone})"/>',
              text(kx + font * 1.15, font, key, tone="soft"))
        kx += font * (2.6 + 0.53 * len(key))
    hits = []
    for i, r in enumerate(rows):
        y0 = top + i * pitch
        by = y0 + (1.5 * font if stacked else (pitch - thick) / 2)
        if stacked:
            c.add(text(2, y0 + 1.15 * font, r["label"], weight=600))
        else:
            c.add(text(191, by + thick * 0.8, r["label"], anchor="end", weight=600))
        at = 0
        for v, tone in zip(r["values"], ["second" if change and r["values"][0] < 0 else "accent", "muted"]):
            a, b = sorted((x(at), x(at + v)))
            if b - a > 0:
                # a 2px gap separates segments
                c.add(f'<rect x="{a + (2 if at else 0):.1f}" y="{by:.1f}" width="{max(1.5, b - a - (2 if at else 0)):.1f}" height="{thick:.1f}" rx="2" fill="var(--sr-{tone})"/>')
            at += v
        end = x(at)
        c.add(text(end + (-7 if at < 0 else 7), by + thick * 0.82, label(at) if change else " + ".join(label(v) for v in r["values"] if v), anchor="end" if at < 0 else "start", weight=700))
        tip = [r["label"]]
        if change:
            tip += [f"{fmt(r['then'], 'count')} to {fmt(r['now'], 'count')}"]
        else:
            tip += [f"{k}: {v}" for k, v in zip(keys, r["values"])]
        hits.append((0, y0, c.w, pitch, end, tip))
    c.add(f'<line x1="{x(0):.1f}" x2="{x(0):.1f}" y1="{top}" y2="{top + len(rows) * pitch:.1f}" stroke="var(--sr-axis)"/>')
    c.hits(hits)
    return c.svg(chart)


DRAW = {"lines": draw_lines, "ranges": draw_ranges, "releases": draw_releases, "changes": draw_bars, "launch-gap": draw_bars}


def draw_all(frozen):
    """{(chart id, size): svg text}"""
    return {(cid, size): DRAW[chart["type"]](chart, size) for cid, chart in frozen["charts"].items() for size in SIZES}


def png_key(chart, svg):
    """What the PNG was made from: its drawing and the title set above it."""
    return hashlib.sha256(json.dumps([chart["title"], chart.get("note", ""), svg]).encode()).hexdigest()[:16]


def svg_path(run_date, cid, size):
    return os.path.join(SVG_DIR, run_date, f"{cid}-{size}.svg")


# --- commands ---------------------------------------------------------------

def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def cmd_facts(as_of=None):
    config = read_json(build.CONFIG)
    print("| series | now | quarter earlier | change | usual wobble | verdict |\n|---|---|---|---|---|---|")
    for s in config["series"]:
        if s["granularity"] not in ("weekly", "monthly") or s.get("cumulative") is False and s["kind"] == "model-gap":
            continue
        for name in build.load_series(s, as_of)[0]:
            rows, granularity = complete_points(config, f"{s['id']}/{name}", as_of)
            c = compare(rows, granularity)
            if not c or not c["ratio"] or c["noise"] is None or (c["now"] < 1000 and s.get("value_format") != "percent"):
                continue
            f = s.get("value_format")
            print(f"| {s['id']}/{name} | {build.fmt_value(c['now'], f)} | {build.fmt_value(c['then'], f)} | "
                  f"{change_text(c, f)} | ±{100 * c['noise']:.0f}% | {c['verdict']} |")
    print("\nRestated by the source since the run before (complete periods, 5% or more):")
    for s in config["series"]:
        for name, pts in build.load_series(s, as_of)[0].items():
            moved = []
            for start, p in sorted(pts.items()):
                # a run made before the period ended is not a restatement
                runs = sorted((d, v) for d, v in p["runs"].items() if d > p["e"])
                if len(runs) > 1 and not p["partial"] and runs[-2][1] and abs(runs[-1][1] / runs[-2][1] - 1) >= 0.05 and p["v"] >= 1000:
                    moved.append(f"{start} {100 * (runs[-1][1] / runs[-2][1] - 1):+.0f}%")
            if moved:
                print(f"- {s['id']}/{name}: {', '.join(moved[-10:])}")


def cmd_build(run_date, refreeze):
    spec_path = os.path.join(SPEC_DIR, f"{run_date}.json")
    frozen_path = os.path.join(FROZEN_DIR, f"{run_date}.json")
    spec = read_json(spec_path)
    if refreeze or not os.path.exists(frozen_path):
        frozen = freeze(read_json(build.CONFIG), spec, run_date)
    else:
        frozen = read_json(frozen_path)
        # wording can still be edited after the numbers are frozen
        for cid, chart in spec["charts"].items():
            frozen["charts"][cid].update({k: chart[k] for k in ("title", "note", "alt") if k in chart})
    os.makedirs(os.path.join(SVG_DIR, run_date), exist_ok=True)
    for (cid, size), svg in draw_all(frozen).items():
        with open(svg_path(run_date, cid, size), "w", encoding="utf-8") as f:
            f.write(svg)
        if size == "email":
            frozen["charts"][cid]["png"] = png_key(frozen["charts"][cid], svg)
    os.makedirs(FROZEN_DIR, exist_ok=True)
    with open(frozen_path, "w", encoding="utf-8") as f:
        json.dump(frozen, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print(f"built {len(frozen['charts'])} charts; now run: node tools/stats/render-png.mjs {run_date}", file=sys.stderr)


def cmd_check():
    problems = []
    for path in sorted(glob.glob(os.path.join(FROZEN_DIR, "*.json"))):
        frozen = read_json(path)
        for (cid, size), svg in draw_all(frozen).items():
            target = svg_path(frozen["date"], cid, size)
            if not os.path.exists(target) or open(target, encoding="utf-8").read() != svg:
                problems.append(f"{os.path.relpath(target, ROOT)} is stale")
            if size == "email":
                key = png_key(frozen["charts"][cid], svg)
                png = os.path.join(ROOT, "static", "images", "stats", frozen["date"], f"{cid}-{key}.png")
                if not os.path.exists(png):
                    problems.append(f"{os.path.relpath(png, ROOT)} is missing")
    for p in problems:
        print(p, file=sys.stderr)
    return 1 if problems else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    f = sub.add_parser("facts")
    f.add_argument("--as-of", metavar="DATE", help="use only what had been collected by DATE (YYYY-MM-DD)")
    b = sub.add_parser("build")
    b.add_argument("date")
    b.add_argument("--refreeze", action="store_true", help="re-read the series instead of keeping the frozen numbers")
    sub.add_parser("check")
    args = ap.parse_args()
    if args.command == "facts":
        cmd_facts(args.as_of)
    elif args.command == "build":
        cmd_build(args.date, args.refreeze)
    else:
        sys.exit(cmd_check())


if __name__ == "__main__":
    main()
