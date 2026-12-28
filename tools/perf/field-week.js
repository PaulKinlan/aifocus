// Real-visitor speed for one week, across every site in the Cloudflare account.
//
// This file is one async arrow function, run as it is through the Cloudflare
// connector's `execute` tool (which supplies `cloudflare` and `accountId`), so
// no API token is needed. Set END to the last day of the week to measure.
// Save the result as <week directory>/<END>.json, then run report.mjs.
//
// It asks for one day at a time because Cloudflare returns 1 row in 10 for
// longer ranges, and for days more than about 8 days old. Run it within a day
// or two of END, or the week is measured from a tenth of its page loads.
async () => {
  const END = "YYYY-MM-DD";

  const DAY = 864e5;
  const LIMIT = 10000;
  const iso = (time) => new Date(time).toISOString().slice(0, 10);
  const gql = async (query) => {
    const reply = await cloudflare.request({ method: "POST", path: "/graphql", body: { query } });
    if (reply.errors?.length) throw new Error(JSON.stringify(reply.errors));
    return reply.data;
  };

  // aifoc.us reports under two tags, so sites are grouped by host.
  const rows = [];
  for (let day = Date.parse(END) - 6 * DAY; day <= Date.parse(END); day += DAY) {
    const data = await gql(`{ viewer { accounts(filter: { accountTag: "${accountId}" }) {
      rows: rumWebVitalsEventsAdaptive(limit: ${LIMIT}, filter: { date: "${iso(day)}" }) {
        bot userAgentBrowser requestHost requestPath sampleInterval
        largestContentfulPaint interactionToNextPaint cumulativeLayoutShift timeToFirstByte
      } } } }`);
    const found = data.viewer.accounts[0].rows;
    if (found.length === LIMIT) throw new Error(`${iso(day)} hit the ${LIMIT} row limit`);
    rows.push(...found);
  }

  // Nearest-rank percentile. -1 means the browser did not report the metric.
  const summary = (list, field, scale, digits) => {
    const values = list.map((row) => row[field]).filter((v) => v >= 0).sort((a, b) => a - b);
    const at = (q) => Number((values[Math.ceil(q * values.length) - 1] / scale).toFixed(digits));
    return values.length ? { n: values.length, p50: at(0.5), p75: at(0.75) } : { n: 0 };
  };
  const measure = (list) => ({
    lcp: summary(list.filter((r) => r.largestContentfulPaint > 0), "largestContentfulPaint", 1000, 0),
    inp: summary(list, "interactionToNextPaint", 1000, 0),
    cls: summary(list, "cumulativeLayoutShift", 1, 3),
    ttfb: summary(list.filter((r) => r.timeToFirstByte > 0), "timeToFirstByte", 1000, 0),
  });
  const groupBy = (list, key) => {
    const groups = {};
    for (const row of list) (groups[key(row)] ??= []).push(row);
    return groups;
  };

  // Automated traffic: rows Cloudflare marks as bots, and rows whose browser it
  // cannot name.
  const visits = rows.filter((row) => !row.bot && row.userAgentBrowser !== "Unknown");

  // Plenty of automated loads still pass as Chrome. In December 2026,
  // html-in-canvas.page had 163 loads "from kagi.com" with 2 interactions between
  // them, far slower than the rest. So speed is judged on loads where somebody
  // clicked, tapped or typed; `allLoads` keeps the LCP of the rest in view.
  const interacted = (row) => row.interactionToNextPaint >= 0;

  const sites = {};
  for (const [host, list] of Object.entries(groupBy(visits, (row) => row.requestHost))) {
    if (list.length < 30) continue;
    const used = list.filter(interacted);
    sites[host] = { allLoads: measure(list).lcp, ...measure(used), pages: {} };
    for (const [path, loads] of Object.entries(groupBy(used, (row) => row.requestPath))) {
      if (loads.length >= 30) sites[host].pages[path] = measure(loads);
    }
  }
  return {
    end: END,
    sampleInterval: Math.max(1, ...rows.map((row) => row.sampleInterval)),
    rows: rows.length,
    automated: rows.length - visits.length,
    sites,
  };
}
