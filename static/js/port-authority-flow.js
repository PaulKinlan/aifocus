const figure = document.querySelector("figure[data-flow]");

if (figure) {
  const stepList = document.getElementById(figure.dataset.steps);
  const steps = stepList ? Array.from(stepList.querySelectorAll("li[data-step]")) : [];
  const btn = (name) => figure.querySelector(`[data-go="${name}"]`);
  const nowEl = figure.querySelector(".flow-now");
  const countEl = document.getElementById("flow-count");
  const art = figure.querySelector(".flow-art");
  const hops = Array.from(figure.querySelectorAll(".hop[data-step]"));
  const partsFrom = Array.from(figure.querySelectorAll("[data-from]"));
  const partsUntil = Array.from(figure.querySelectorAll("[data-until]"));
  const detailsEl = figure.querySelector(".steps-details");

  if (steps.length && btn("start") && nowEl) {
    const last = steps.length;
    const overviewMsg = `All ${last} steps shown. Press Step through it or select any numbered marker to inspect each hop.`;
    let at = 0;

    function sync(focusBtn) {
      if (at) figure.dataset.at = String(at);
      else delete figure.dataset.at;

      for (const hop of hops) {
        const n = Number(hop.dataset.step);
        hop.classList.toggle("done", at > n);
        hop.classList.toggle("now", at === n);
        hop.setAttribute("aria-pressed", at === n ? "true" : "false");
      }

      for (const part of partsFrom) {
        part.classList.toggle("later", at > 0 && at < Number(part.dataset.from));
      }

      for (const part of partsUntil) {
        part.classList.toggle("over", at > Number(part.dataset.until));
      }

      for (const li of steps) {
        li.classList.toggle("now", Number(li.dataset.step) === at);
      }

      btn("start").hidden = at > 0;
      btn("back").hidden = at === 0;
      btn("next").hidden = at === 0;
      btn("all").hidden = at === 0;
      btn("back").disabled = at <= 1;
      btn("next").disabled = at >= last;

      if (countEl) {
        countEl.textContent = at ? `Step ${at} / ${last}` : `All ${last} hops visible`;
      }

      nowEl.textContent = at
        ? `Step ${at} of ${last}: ${steps[at - 1].textContent.trim()}`
        : overviewMsg;

      if (at > 0 && art && art.scrollWidth > art.clientWidth) {
        const mark = figure.querySelector(".hop.now .num");
        if (mark) {
          const box = mark.getBoundingClientRect();
          const frame = art.getBoundingClientRect();
          if (box.left < frame.left + 24 || box.right > frame.right - 24) {
            const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            art.scrollTo({
              left: art.scrollLeft + box.left - frame.left - art.clientWidth / 2,
              behavior: reduced ? "auto" : "smooth",
            });
          }
        }
      }

      if (focusBtn && btn(focusBtn) && !btn(focusBtn).hidden) {
        btn(focusBtn).focus();
      }
    }

    function go(to, focusBtn) {
      at = Math.min(Math.max(to, 0), last);
      sync(focusBtn);
    }

    btn("start").addEventListener("click", () => go(1, "next"));
    btn("next").addEventListener("click", () => go(at + 1, at + 1 >= last ? "back" : null));
    btn("back").addEventListener("click", () => go(at - 1, at - 1 <= 1 ? "next" : null));
    btn("all").addEventListener("click", () => go(0, "start"));

    for (const hop of hops) {
      const n = Number(hop.dataset.step);
      hop.addEventListener("click", () => go(n));
      hop.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          go(n);
        }
      });
    }

    for (const li of steps) {
      li.addEventListener("click", () => {
        if (detailsEl && !detailsEl.open) detailsEl.open = true;
        go(Number(li.dataset.step));
      });
    }

    figure.addEventListener("keydown", (event) => {
      if (at === 0) return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        go(Math.min(last, at + 1));
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        go(Math.max(1, at - 1));
      }
    });

    sync();
  }
}
