const root = document.querySelector("[data-labs-index]");

if (root) {
  const layerSelect = root.querySelector("[data-labs-layer]");
  const statusSelect = root.querySelector("[data-labs-status]");
  const searchInput = root.querySelector("[data-labs-search]");
  const countEl = root.querySelector("[data-labs-count]");
  const resetBtn = root.querySelector("[data-labs-reset]");
  const cards = Array.from(root.querySelectorAll("article[data-lab-slug]"));

  function applyFilters() {
    const layer = layerSelect ? layerSelect.value : "all";
    const status = statusSelect ? statusSelect.value : "all";
    const query = searchInput ? searchInput.value.trim().toLowerCase() : "";

    let visible = 0;
    for (const card of cards) {
      const cardLayer = card.getAttribute("data-layer") || "";
      const cardStatus = card.getAttribute("data-status") || "";
      const cardSearch = (card.getAttribute("data-search") || "").toLowerCase();

      const matchLayer = layer === "all" || cardLayer === layer;
      const matchStatus = status === "all" || cardStatus === status;
      const matchQuery = !query || cardSearch.includes(query);

      const show = matchLayer && matchStatus && matchQuery;
      card.hidden = !show;
      if (show) visible += 1;
    }

    if (countEl) {
      countEl.textContent = `Showing ${visible} of ${cards.length} labs`;
    }
  }

  if (layerSelect) layerSelect.addEventListener("change", applyFilters);
  if (statusSelect) statusSelect.addEventListener("change", applyFilters);
  if (searchInput) searchInput.addEventListener("input", applyFilters);
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      if (layerSelect) layerSelect.value = "all";
      if (statusSelect) statusSelect.value = "all";
      if (searchInput) searchInput.value = "";
      applyFilters();
    });
  }

  applyFilters();
}
