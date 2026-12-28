# Speed: what is measured, and when to act

The aim is that the sites keep getting faster for readers, without a stream of
small changes that nobody would notice.

## Where the numbers come from

Cloudflare Web Analytics already records Core Web Vitals from real visits to
aifoc.us and the other sites in the Cloudflare account. Nothing is added to the
pages, and there is no separate store of visitor data.

`tools/perf/field-week.js` summarises one week. It runs through the Cloudflare
connector, so it needs no API token. `tools/perf/report.mjs` reads the saved
weeks and applies the rule below:

```sh
node tools/perf/report.mjs /mnt/project-files/perf/weeks
```

A scheduled Claude task runs both every Monday. It does not use GitHub Actions.

Three properties of the data matter:

- **Ask for one day at a time, within about a week.** Longer ranges, and older
  days, come back as 1 row in 10.
- **Speed is judged on loads where somebody clicked, tapped or typed.** Many
  automated loads are not marked as bots. In the week ending 2026-12-27,
  html-in-canvas.page had 163 loads with kagi.com as the referrer and 2
  interactions between them, and its LCP was 4.1 s with those loads and 2.1 s for
  loads with an interaction. The cost is that people who left before interacting are
  not counted, so the report also prints LCP for all loads.
- **Most of the other sites leave out visitors in the EU**, because of their Web
  Analytics setting. aifoc.us does not.

## When a fix is worth doing

All figures are 75th percentiles. Largest Contentful Paint (LCP) is when the
main content appears, Interaction to Next Paint (INP) is the delay after a click
or key press, and Cumulative Layout Shift (CLS) is how much the page jumps.

Do speed work when one of these is true:

1. **Over the limit.** The median of the last four weeks is over Google's
   ["good" limit](https://web.dev/articles/vitals): LCP 2.5 s, INP 200 ms, CLS 0.1.
   At least two weeks need 30 or more loads with an interaction.
2. **Slower than before.** LCP over the last four weeks is at least 200 ms and
   at least 20% worse than the best earlier four weeks. The comparison is with the
   best period, so slow drift is caught and every improvement becomes the new mark.
3. **A large saving is available.** A change is expected to take at least 200 ms
   off LCP at the 75th percentile, for a page or group of readers with at least
   10% of a site's loads. `report.mjs` cannot see this one; estimate it from the data
   before starting, and check it in the weeks after.

Otherwise leave it alone. Shaving a few kilobytes, merging small files or
raising a Lighthouse score is not a reason by itself.

The 200 ms floor sits above the noise. Resampling the 76 aifoc.us loads from the
week ending 2026-12-27 gives a 95% range for the four-week figure of 530 to 641 ms
around 580 ms, so a smaller change could not be told apart from chance.

## Starting point, week ending 2026-12-27

| Site | Loads with an interaction | LCP | INP | CLS |
| --- | --- | --- | --- | --- |
| aifoc.us | 93 | 0.58 s | 40 ms | 0.001 |
| html-in-canvas.page | 47 | 2.06 s | 88 ms | 0.000 |
| well-known.page | 44 | 1.72 s | 24 ms | 0.000 |

mix.email, chrome-platform-showcase.com and extensibleweb.app had fewer than 30
such loads, which is too few to judge.
