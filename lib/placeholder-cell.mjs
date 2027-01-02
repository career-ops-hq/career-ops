/**
 * lib/placeholder-cell.mjs — is a tracker cell a PLACEHOLDER rather than a value?
 *
 * A company cell carrying no letter and no digit names nothing: `?` is the
 * documented marker for an undisclosed end employer (#1596), and `—` / `-` are
 * the tracker's no-data sentinels (#1799). They must never be treated as an
 * identity. Two ways that goes wrong, both already paid for:
 *
 *   - substring-matching `?` turns punctuation into a company signal. Because
 *     replies ask questions, it matched almost every mail, scored 2, and reached
 *     confidence `high` next to any post-application keyword (#3001).
 *   - normalizing it to a key yields the EMPTY STRING, which reads as "unusable
 *     row" to a caller that skips falsy keys — so the row is dropped silently
 *     rather than handled.
 *
 * One definition because there were two. reply-matcher.mjs and
 * process-quality.mjs each grew the same body with the same rationale,
 * independently, while rejection-latency.mjs — the third reader of the same two
 * files — had neither and took the second failure above. A helper that exists
 * twice is a helper the next caller can miss a third time.
 *
 * Lives in lib/ rather than tracker-parse.mjs deliberately: reply-matcher.mjs
 * has no imports at all today, and tracker-parse.mjs reads the filesystem.
 * Pointing a pure matcher at an fs-importing module to share four characters of
 * regex is the wrong trade. This file, like lib/local-today.mjs and
 * lib/ascii-fold.mjs, imports nothing.
 */

/**
 * NOTE ON `undefined` — a deliberate difference from the two bodies this
 * replaced. They tested the value directly, so `test(undefined)` stringified it
 * to "undefined", found letters, and answered FALSE: a missing cell was "not a
 * placeholder". Here `String(value ?? '')` makes it '', which answers TRUE.
 *
 * True is the right answer — a cell that is not there names nothing, exactly
 * like `?` — and every current call site guards before calling, so nothing
 * changes today. Stated because a future caller passing a possibly-absent cell
 * gets the new answer, and the old one was an artifact of coercion rather than
 * a decision.
 *
 * @param {unknown} value - Raw cell text.
 * @returns {boolean} true when the cell carries no letter and no digit.
 */
export function isPlaceholderCompany(value) {
  return !/[\p{L}\p{N}]/u.test(String(value ?? ''));
}

// What an evaluation writes for a company or title its posting does not give. lib/eval-context.mjs
// asks for "Unknown", and a model can put that into language.output: qwen2.5:7b wrote "Unbekannt".
const UNNAMED_WORDS = [
  'unknown', 'undisclosed', 'confidential', 'n/a', 'not (?:stated|specified|disclosed|named|provided)',
  'unbekannt', 'vertraulich', 'nicht (?:genannt|angegeben|bekannt)', // de
  'inconnue?', 'confidentiel(?:le)?', 'non (?:précisé|communiqué|spécifié)e?', // fr
  'desconocid[oa]', 'confidencial', 'no (?:especificad|indicad|revelad)[oa]', // es
  'desconhecid[oa]', 'não (?:especificad|informad|divulgad)[oa]', // pt
  'sconosciut[oa]', 'riservat[oa]', 'non (?:specificat|indicat)[oa]', // it
  'onbekend', 'vertrouwelijk', 'niet (?:vermeld|bekend|gespecificeerd)', // nl
  'ukendt', 'fortrolig', 'ikke (?:oplyst|angivet)', // da
  'ukjent', 'konfidensielt?', 'ikke oppgitt', // nb
  'okän[dt]', 'konfidentiellt?', '(?:ej|inte) angi(?:ven|vet)', // sv
  'nieznan[yae]', 'poufn[yae]', 'nie podano', // pl
  'bilinmiyor', 'bilinmeyen', 'gizli', 'belirtilmemiş', // tr
  'неизвестн(?:о|ый|ая)', 'конфиденциально', 'не указан[оа]?', // ru
  'невідом(?:о|ий|а)', 'конфіденційно', 'не вказан[оаий]{1,2}', // ua
  'không (?:rõ|xác định|tiết lộ|được nêu)', 'chưa (?:rõ|xác định)', 'bảo mật', // vi
  'tidak (?:diketahui|disebutkan)', 'rahasia', // id
  '不明', '非公開', '機密', // ja
  '未知', '未提供', '未透露', '未披露', '保密', // zh
  '알 수 없음', '미상', '비공개', // ko
  'غير معروفة?', 'سري', // ar
  'अज्ञात', 'गोपनीय', // hi
];
const UNNAMED_RE = new RegExp(`^[^\\p{L}\\p{N}]*(?:${UNNAMED_WORDS.join('|')})[^\\p{L}\\p{N}]*$`, 'iu');

/**
 * Whether an evaluation's company or title is one of the ways to say it has none. The word has to
 * be the whole value: "Unknown Worlds" is a company.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isUnnamed(value) {
  return isPlaceholderCompany(value) || UNNAMED_RE.test(String(value).normalize('NFC'));
}
