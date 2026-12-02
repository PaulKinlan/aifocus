const root = document.querySelector("[data-labs-index]");

if (root) {
  const trackSelect = root.querySelector("[data-labs-track]");
  const statusSelect = root.querySelector("[data-labs-status]");
  const searchInput = root.querySelector("[data-labs-search]");
  const countEl = root.querySelector("[data-labs-count]");
  const resetBtn = root.querySelector("[data-labs-reset]");
  const cards = Array.from(root.querySelectorAll("article[data-lab-slug]"));

  function applyFilters() {
    const track = trackSelect ? trackSelect.value : "all";
    const status = statusSelect ? statusSelect.value : "all";
    const query = searchInput ? searchInput.value.trim().toLowerCase() : "";

    let visible = 0;
    for (const card of cards) {
      const cardTrack = card.getAttribute("data-track") || "";
      const cardStatus = card.getAttribute("data-status") || "";
      const cardSearch = (card.getAttribute("data-search") || "").toLowerCase();

      const matchTrack = track === "all" || cardTrack === track;
      const matchStatus = status === "all" || cardStatus === status;
      const matchQuery = !query || cardSearch.includes(query);

      const show = matchTrack && matchStatus && matchQuery;
      card.hidden = !show;
      if (show) visible += 1;
    }

    if (countEl) {
      countEl.textContent = `Showing ${visible} of ${cards.length} labs`;
    }
  }

  if (trackSelect) trackSelect.addEventListener("change", applyFilters);
  if (statusSelect) statusSelect.addEventListener("change", applyFilters);
  if (searchInput) searchInput.addEventListener("input", applyFilters);
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      if (trackSelect) trackSelect.value = "all";
      if (statusSelect) statusSelect.value = "all";
      if (searchInput) searchInput.value = "";
      applyFilters();
    });
  }

  applyFilters();
}
