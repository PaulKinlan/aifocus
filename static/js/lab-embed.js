const frames = Array.from(document.querySelectorAll(".ewa-demo iframe"));

if (frames.length > 0) {
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (
      !data ||
      data.type !== "aifocus:lab-height" ||
      typeof data.height !== "number" ||
      !Number.isFinite(data.height)
    ) {
      return;
    }

    for (const iframe of frames) {
      if (event.source !== iframe.contentWindow) continue;
      let frameOrigin;
      try {
        frameOrigin = new URL(iframe.src, window.location.href).origin;
      } catch {
        continue;
      }
      if (event.origin !== frameOrigin) continue;

      const clamped = Math.max(480, Math.min(2400, Math.ceil(data.height)));
      iframe.style.setProperty("--demo-height", `${clamped}px`);
      return;
    }
  });
}
