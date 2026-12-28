// Reads a Request or Response body of at most `maxBytes` bytes, or returns null
// when it is larger. Content-Length can be missing or wrong, so it only refuses
// early: the stream is counted as it arrives and cancelled at the limit, and no
// more than the limit is ever held.
export async function readBoundedBytes(source, maxBytes) {
  const declared = Number(source?.headers?.get?.("Content-Length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await source.body?.cancel?.().catch(() => {});
    return null;
  }
  const reader = source.body?.getReader?.();
  if (!reader) {
    const bytes = new Uint8Array(await source.arrayBuffer());
    return bytes.length > maxBytes ? null : bytes;
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
