// The hash /api/cv names a cv.md by: SHA-256 of its UTF-8 text, as hex. The
// route computes it with node:crypto; this is the same digest for the browser.
// After a 200 the file on disk is exactly the text that was sent, so a client
// whose response body was lost can still name the file it just wrote.

/**
 * @param {string} text
 * @returns {Promise<string>} the hex digest, or "" where Web Crypto is
 *   unavailable (a page served over plain http on a LAN address) or fails;
 *   never rejects
 */
export async function cvTextHash(text) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return "";
  try {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return ""; // never turn a save that worked into a failed one
  }
}

/**
 * The hash to record after a save that returned 200 but no usable hash. Hash
 * the written text locally; where that can't be done, ask GET /api/cv and take
 * its hash only while cv.md still holds exactly that text. If the file has
 * changed since, return "" so the next save is refused as a conflict instead
 * of silently overwriting the newer file.
 *
 * @param {string} text the text the save wrote
 * @param {(url: string) => Promise<Response>} [get]
 * @returns {Promise<string>} never rejects
 */
export async function savedCvHash(text, get = (url) => fetch(url, { cache: "no-store" })) {
  const local = await cvTextHash(text);
  if (local) return local;
  try {
    const res = await get("/api/cv");
    if (!res.ok) return "";
    const disk = await res.json();
    return disk && disk.content === text && typeof disk.hash === "string" ? disk.hash : "";
  } catch {
    return "";
  }
}
