// @ts-check

/**
 * Tokenize an HTML/XML tag's attribute pairs sequentially.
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
 * Values may be double-quoted, single-quoted, or unquoted. HTML allows an
 * unquoted value (`<a href=/jobs/123>`, `<link rel=alternate>`); it ends at
 * whitespace or `>`, and characters such as `"`, `'`, `=`, `<` or a backtick
 * stay inside it. An unterminated quoted value consumes the rest of the tag,
 * so attributes are not read from inside it.
 *
 * @param {string} tag
 * @returns {Record<string, string>}
 */
export function attrsOf(tag) {
  /** @type {Record<string, string>} */
  const attrs = {};
  // The second and third alternatives step over a name with no value, or a
  // stray character, so a long run of letters is scanned once, not once per
  // starting position. The value alternatives are tried in order: double
  // quoted, single quoted, unquoted, then an unterminated quoted value that
  // swallows the rest of the tag.
  const re = /([a-zA-Z_:][-\w:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'][^\s>]*)|["'][\s\S]*$)|[a-zA-Z_:][-\w:.]*|[\s\S]/g;
  let m;
  while ((m = re.exec(tag))) {
    if (m[1] !== undefined) {
      const value = m[2] ?? m[3] ?? m[4];
      if (value !== undefined) attrs[m[1].toLowerCase()] = value;
    }
  }
  return attrs;
}
