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
