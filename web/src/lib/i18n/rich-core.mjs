export const RICH_TOKEN_RE = /<(\w+)>([\s\S]*?)<\/\1>|\{(\w+)\}/g;

/**
 * Tokenize and substitute `<tag>chunk</tag>` and `{slot}` placeholders.
 * Unknown names are preserved as literal text so typos are visible.
 */
export function applyRichParts(text, parts, wrap = (node, _key) => node) {
  const out = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(RICH_TOKEN_RE)) {
    const index = match.index ?? 0;
    if (index > last) out.push(text.slice(last, index));
    const [whole, tag, chunk, slot] = match;
    const name = tag ?? slot;
    const part = Object.hasOwn(parts, name) ? parts[name] : undefined;
    if (part === undefined) {
      out.push(whole);
    } else {
      const node = typeof part === "function" ? part(chunk ?? "") : part;
      out.push(wrap(node, key++));
    }
    last = index + whole.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
