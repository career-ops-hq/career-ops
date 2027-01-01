// Cut text to at most `max` UTF-16 units without splitting a surrogate pair.
// String#slice counts units, so a cut that lands between the halves of an emoji
// or a rare CJK character leaves a lone high surrogate. Written to a file or
// printed, that becomes U+FFFD.

/**
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
export function cutText(text, max) {
  const out = text.slice(0, max);
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff && text.length > out.length) return out.slice(0, -1);
  return out;
}
