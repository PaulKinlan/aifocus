// Hover readout for the charts of a stats report (layouts/stats/page.html).
// tools/stats/report.py draws an invisible rect.sr-hit per period, row or bar:
// data-tip holds the lines to show, split by "|", data-x where the guide line goes. The same
// numbers are in the table under each chart, so nothing here is the only way
// to read a value.
import { cssScale, tooltipLeft, userToCss } from "./stats-chart-geometry.js";

for (const plot of document.querySelectorAll(".sr-plot")) {
  const svg = plot.querySelector("svg");
  if (!svg) continue;
  const tip = document.createElement("div");
  tip.className = "sr-tip";
  tip.hidden = true;
  tip.setAttribute("aria-hidden", "true");
  plot.append(tip);

  const show = (hit) => {
    const [title, ...rows] = hit.dataset.tip.split("|");
    const heading = document.createElement("strong");
    heading.textContent = title;
    tip.replaceChildren(heading, ...rows.map((row) => {
      const line = document.createElement("span");
      line.textContent = row;
      return line;
    }));
    tip.hidden = false;
    const width = plot.clientWidth;
    const scale = cssScale(svg.viewBox.baseVal.width, width);
    tip.style.left = `${tooltipLeft(userToCss(Number(hit.dataset.x), scale), tip.offsetWidth, width)}px`;
    // rows of a range chart are stacked, so follow the row; columns stay at the top
    const y = userToCss(Number(hit.getAttribute("y")), scale);
    tip.style.top = `${Math.max(0, y - (y > 30 ? tip.offsetHeight - 8 : 0))}px`;
    plot.querySelector(".sr-hit.is-on")?.classList.remove("is-on");
    hit.classList.add("is-on");
  };
  const hide = () => {
    tip.hidden = true;
    plot.querySelector(".sr-hit.is-on")?.classList.remove("is-on");
  };

  plot.addEventListener("pointerover", (event) => {
    const hit = event.target.closest(".sr-hit");
    if (hit) show(hit);
  });
  plot.addEventListener("pointerleave", (event) => {
    // a touch "leaves" as the finger lifts; keep the readout until the next tap
    if (event.pointerType === "mouse") hide();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!plot.contains(event.target)) hide();
  });
}
