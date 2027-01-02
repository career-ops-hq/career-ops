// Core-only installs omit web/, and Turbopack is rooted at web/. Keep this
// module identical in lib/ and web/src/lib/core/ (scan-filter-words.test.mjs).
/** Keep the first spelling of each word. Only the web input has a size limit. */
export function cleanFilterWords(v, limit = Infinity) {
  if (v == null) return [];
  const arr = Array.isArray(v) ? v : [v];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (typeof item !== "string") continue;
    const k = item.trim();
    if (!k) continue;
    if (!/[\p{L}\p{N}]/u.test(k)) continue; // drop punctuation-only junk (e.g. a stray "*")
    const key = k.normalize("NFKC").toLowerCase().normalize("NFKC");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(k);
    if (out.length >= limit) break;
  }
  return out;
}
