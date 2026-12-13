// @ts-check

/**
 * Tokenize an HTML/XML tag's `name="value"` attribute pairs sequentially.
 *
 * Attributes are tokenized sequentially with a global regex rather than
 * searched for with a standalone `rel=`/`href=` pattern. A standalone pattern
 * scans the ENTIRE tag text, including the inside of other attributes' quoted
 * values — so a same-host attack tag like
 * `<link data=" rel='alternate' href='.../WRONG'" rel="self" href="REAL"/>`
 * has a `rel='alternate' href='...'` substring inside `data="..."` that is
 * preceded by whitespace exactly like a real attribute, defeating even a
 * precisely word-boundary-anchored pattern. Sequential tokenization can't make
 * this mistake because each match consumes a full `name="value"` pair before
 * the next match starts, so a quoted value's contents are never re-scanned as
 * siblings.
 *
 * @param {string} tag
 * @returns {Record<string, string>}
 */
export function attrsOf(tag) {
  /** @type {Record<string, string>} */
  const attrs = {};
  const re = /([a-zA-Z_:][-\w:.]*)\s*=\s*(["'])((?:(?!\2)[\s\S])*)\2/g;
  let m;
  while ((m = re.exec(tag))) attrs[m[1].toLowerCase()] = m[3];
  return attrs;
}
