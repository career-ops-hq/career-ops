/**
 * lib/estimate-tokens.mjs — the character-based token estimate the evaluators
 * budget their prompts with.
 *
 * It must not import context-budget.mjs or token-optimizer.mjs. Both count
 * tokens and context-budget.mjs calls token-optimizer.mjs, so keeping the
 * estimate in either one makes them an import cycle.
 */

// Four characters per token is the rate of English. Tokenizers cut other scripts finer: about
// one token per Chinese, Japanese or Korean character, the Japanese length mark included, and one
// per two letters in Cyrillic, Arabic, Devanagari or accented Latin. An emoji is a token or more,
// also one that is drawn in colour only when U+FE0F follows it (\u2764, \u26a0), and so is any
// other character past U+FFFF, such as the bold letters some postings are set in.
const ONE_TOKEN_RE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u30fc\uff70\p{Extended_Pictographic}\u{10000}-\u{10ffff}]/gu;
const NON_ASCII_LETTER_RE = /(?![A-Za-z])[\p{L}\p{M}]/gu;

/**
 * Estimate the number of tokens in a text string.
 *
 * Uses a character-based heuristic with one rate per kind of script: a CJK
 * character, an emoji or a character past U+FFFF is a token, any other non-ASCII
 * letter half a token, and everything else a quarter. Whitespace is collapsed before counting. This is ~12% accurate
 * for English prose, which is sufficient when combined with a safety margin.
 *
 * @param {string} text - The text to estimate tokens for.
 * @returns {number} Estimated token count (always ≥ 0).
 */
export function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  // Collapse whitespace (tokens aren't sensitive to repeated spaces/newlines)
  const effective = text.replace(/\s+/g, ' ');
  // Counted as matches, not as the length removed: a rare Han character is two UTF-16 units.
  const whole = effective.match(ONE_TOKEN_RE)?.length ?? 0;
  const rest = effective.replace(ONE_TOKEN_RE, '');
  const letters = rest.match(NON_ASCII_LETTER_RE)?.length ?? 0;
  const other = rest.replace(NON_ASCII_LETTER_RE, '').length;
  return Math.ceil(whole + letters / 2 + other / 4);
}
