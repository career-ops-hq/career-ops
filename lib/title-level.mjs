/**
 * title-level.mjs — the level word of a job title as its own value.
 *
 * "Sr. Fraud Analyst II", "AVP, Model Risk" and "Senior Director of Compliance"
 * carry a level that is hard to filter or count from the title text. This returns
 * it and leaves the title untouched. The coarse tier of classify-tier.mjs
 * (intern / entry / mid / senior) is a different value and is not changed.
 *
 * First match wins, highest level first. '' when the title names no level.
 */

const RULES = [
  ['C-Level', /\bchief\b.*\bofficer\b|\bc[eftio]o\b/i],
  ['EVP', /\bevp\b|\bexecutive vice president\b/i],
  ['SVP', /\bsvp\b|\b(?:senior|sr\.?) vice president\b/i],
  ['AVP', /\bavp\b|\b(?:assistant|asst\.?) vice president\b/i],
  ['VP', /\bvp\b|\bvice president\b/i],
  ['Head', /\bhead of\b|\bglobal head\b/i],
  ['Senior Director', /\b(?:senior|sr\.?) director\b/i],
  ['Director', /\bdirector\b/i],
  ['Principal', /\bprincipal\b/i],
  // "Staff Nurse" and "Chief of Staff" use the word without meaning the level.
  ['Staff', /(?<!\bchief of )\bstaff\b(?! (?:accountant|nurse|auditor))/i],
  ['Senior Manager', /\b(?:senior|sr\.?) (?:manager|mgr)\b|\bmanager,? senior\b/i],
  ['Manager', /\bmanager\b|\bmgr\b/i],
  // As in classify-tier.mjs, lead generation is the work. "Lead Gen AI" still names a lead.
  ['Lead', /\blead\b(?![\s-]+(?:generation\b|gen\b(?![\s-]*ai\b)))/i],
  ['Sr', /\bsenior\b|\bsr\b/i],
  ['III', /(?:^|[\s,(-])(?:iii|level 3|lvl 3)(?=$|[\s,)-])/i],
  ['II', /(?:^|[\s,(-])(?:ii|level 2|lvl 2)(?=$|[\s,)-])/i],
  // Upper case only: a lower-case "i" is a word in several languages.
  ['I', /(?:(?:\S\s+|\()I|(?:^|[\s,(-])(?:[Ll]evel|[Ll]vl) 1)(?=$|[\s,)]|\s-\s)/],
  ['Jr', /\bjunior\b|\bjr\b|\bassociate\b/i],
  ['Intern', /\bintern(?:ship)?\b|\bco-?op\b/i],
];

/**
 * @param {unknown} title
 * @returns {string} one of the level names above, or ''
 */
export function deriveTitleLevel(title) {
  if (typeof title !== 'string') return '';
  // "Assistant to the Vice President" names who the role serves, not its level.
  const text = title.replace(/\s+/g, ' ').replace(/\b(chief of staff|assistant|advis[eo]r) to\b.*$/i, '$1').trim();
  return RULES.find(([, re]) => re.test(text))?.[0] ?? '';
}
