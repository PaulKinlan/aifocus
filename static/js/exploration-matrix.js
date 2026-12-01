const root = document.querySelector("[data-exploration-matrix]");

if (root) {
  const layerSelect = root.querySelector("[data-filter-layer]");
  const statusSelect = root.querySelector("[data-filter-status]");
  const searchInput = root.querySelector("[data-filter-search]");
  const countEl = root.querySelector("[data-filter-count]");
  const resetBtn = root.querySelector("[data-filter-reset]");
  const rows = Array.from(root.querySelectorAll("tbody tr[data-slug]"));

  function applyFilters() {
    const layer = layerSelect ? layerSelect.value : "all";
    const status = statusSelect ? statusSelect.value : "all";
    const query = searchInput ? searchInput.value.trim().toLowerCase() : "";

    let visible = 0;
    for (const row of rows) {
      const rowLayer = row.getAttribute("data-layer") || "";
      const rowStatus = row.getAttribute("data-status") || "";
      const rowSearch = (row.getAttribute("data-search") || "").toLowerCase();

      const matchLayer = layer === "all" || rowLayer === layer;
      const matchStatus = status === "all" || rowStatus === status;
      const matchQuery = !query || rowSearch.includes(query);

      const show = matchLayer && matchStatus && matchQuery;
      row.hidden = !show;
      if (show) visible += 1;
    }

    if (countEl) {
      countEl.textContent = `Showing ${visible} of ${rows.length} prototypes`;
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
