#!/usr/bin/env python3
"""
tools/stats/collect-directories.py - how many entries public agent directories
list, written as a run CSV for tools/stats/build.py.

    python3 tools/stats/collect-directories.py --series agent-directories

No credentials. Neither directory publishes its history, so each run is a
snapshot dated with the run date.
  mcp-registry  walks https://registry.modelcontextprotocol.io/v0/servers (latest
                version of each server, 100 a page) and counts distinct names
                with status "active". About 1,000 requests, a minute or two.
  x402-bazaar   reads pagination.total from Coinbase's x402 discovery API.
"""

import urllib.parse

from collector_common import UA, CollectorDataError, fetch_json_capped, non_negative_int, series_args, write_rows

REGISTRY = "https://registry.modelcontextprotocol.io/v0/servers"
BAZAAR = "https://api.cdp.coinbase.com/platform/v2/x402/discovery/resources?limit=1"
MAX_PAGES = 20000


def count_mcp_registry():
    names, cursor = set(), None
    for _ in range(MAX_PAGES):
        q = {"limit": 100, "version": "latest", **({"cursor": cursor} if cursor else {})}
        data = fetch_json_capped(f"{REGISTRY}?{urllib.parse.urlencode(q)}", headers={"User-Agent": UA})
        for item in data["servers"]:
            meta = item.get("_meta", {}).get("io.modelcontextprotocol.registry/official", {})
            if meta.get("status") == "active":
                names.add(item["server"]["name"])
        following = data.get("metadata", {}).get("nextCursor")
        if not following:
            return len(names)
        if following == cursor:
            raise CollectorDataError("mcp registry: the cursor stopped moving")
        cursor = following
    raise CollectorDataError(f"mcp registry: more than {MAX_PAGES} pages")


def count_x402_bazaar():
    data = fetch_json_capped(BAZAAR, headers={"User-Agent": UA})
    return non_negative_int(data["pagination"]["total"], "x402 bazaar total")


SOURCES = {
    "mcp-registry": (count_mcp_registry, "https://registry.modelcontextprotocol.io/"),
    "x402-bazaar": (count_x402_bazaar, "https://docs.cdp.coinbase.com/x402/bazaar"),
}


def main():
    series, run_date, _ = series_args(__doc__, "directories")
    rows = []
    for tool in series["tools"]:
        count, url = SOURCES[tool["source"]]
        rows.append((tool["name"], run_date, run_date, count(), url, 1))
    write_rows(series, run_date, rows)


if __name__ == "__main__":
    main()
