// CV content variants (#6792): data/cv-variants/<name>.md reorder, condense or
// omit what cv.md says and never add a claim. cv.md stays the only fact source.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCareerOpsRoot, getProfilePath } from '../path-resolver.mjs';
import { kebab } from '../cv-templates.mjs';
import { parseCvExperience, checkTitles, matchKey, sectionRoles } from '../cv-title-check.mjs';
import { findExperienceSections } from './cv-markdown.mjs';
import { verifyFacts, maskMarkdownComments, metricClaims } from '../verify-cv-facts.mjs';
import { loadYaml } from './yaml-document.mjs';

// A Markdown file as a reader sees it: HTML comments hold retired text, not evidence.
export const readVisible = (path) => maskMarkdownComments(readFileSync(path, 'utf-8'));
const dirOf = (root) => join(root, 'data', 'cv-variants');

// parseCvExperience takes the next line after the title as dates without
// checking it. A dates line is either one cv.md itself uses (any language), or
// a line made only of date parts: years (2021, '21), month/year (03/21), month
// names, present/current and range separators. A list item means the dates
// line is missing, and prose ("Built a pipeline in 2021") is not dates.
const DATE_EXPR = /(?<!\d)(?:19|20)\d{2}(?!\d)|['’]\d{2}(?!\d)|(?<!\d)\d{1,2}\/\d{2,4}(?!\d)|\b(?:present|current)\b|至今/i;
const DATE_PARTS = /(?<!\d)(?:19|20)\d{2}(?!\d)|['’]\d{2}(?!\d)|(?<!\d)\d{1,2}[/.]\d{2,4}(?!\d)|\d{1,2}\s*月|\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|present|current|now|today|to|since|until)\b\.?|至今|年/gi;
const isDatesLine = (line, known) => !/^\s*(?:[-*+]|\d+[.)])\s/.test(line)
  && (known.has(matchKey('', line.replace(/[*_]/g, '')))
    || (DATE_EXPR.test(line) && !line.replace(/[*_]/g, '').replace(DATE_PARTS, '').replace(/[\s\-–—~/,.|·()]/g, '')));
const cvDates = (text) => new Set(parseCvExperience(text).map((e) => matchKey('', e.dates.replace(/[*_]/g, ''))));
const cvDatesAt = (root) => {
  const p = join(root, 'cv.md');
  return existsSync(p) ? cvDates(readVisible(p)) : new Set();
};
const parseJobs = (text, known = new Set()) => parseCvExperience(text).filter((e) => isDatesLine(e.dates, known));

// Companies of roles that parseCvExperience dropped (lost title or dates marker),
// one per role, so a heading with a second role never hides a broken one. An
// omitted job has no heading, so it is not listed.
function unparsedJobs(text, known) {
  return findExperienceSections(text).flatMap((lines) => sectionRoles(lines))
    .filter((r) => !(r.title && r.dates && isDatesLine(r.dates, known)))
    .map((r) => r.company);
}

// Bullets of each `###` entry, keyed by its parsed {company, dates}. Entries
// parseCvExperience dropped have no key, so they are not listed here.
const ungroup = (t) => t.replace(/(?<=\d),(?=\d{3}\b)/g, ''); // 1,000 is one figure
// A company suffix before a capital ends the sentence: the shared boundary reads it as a full stop (。).
const normBullet = (b) => ungroup(b.replace(/[*_`]/g, '').replace(/(?<=\b(?:Inc|Ltd|Corp|Co)\.)\s+(?=[A-Z])/g, ' 。 ').toLowerCase()).replace(/[*_`]/g, '').replace(/(\d)\s*(?:percent|per cent|pct)\b/g, '$1%').replace(/\s+/g, ' ').trim().replace(/[.;:!?。．]+$/u, '').trim();
function entryBullets(text, known) {
  const out = [];
  for (const lines of findExperienceSections(text)) {
    // A role's bullets bind to that role alone: each role starts where sectionRoles says, so a bullet under a later role is not its earlier role's.
    const roles = new Map(sectionRoles(lines).map((r) => [r.at, r]));
    let cur = null;
    let wrapping = false;
    let header = false;
    for (const [at, line] of lines.entries()) {
      if (roles.has(at)) {
        const r = roles.get(at);
        cur = r.title && r.dates && isDatesLine(r.dates, known) ? { company: r.company, title: r.title, dates: r.dates, bullets: [] } : null;
        if (cur) out.push(cur);
        wrapping = false;
        header = /^ {0,3}#|(?:\*\*|__)\s*$/.test(line); // "**Title** (dates)" is the whole header
      } else if (/^ {0,3}#{2,3}\s/.test(line)) {
        cur = null;
        wrapping = false;
        header = true;
      } else if (cur && /^\s*(?:[-*+•◦▪–]|\d+[.)])\s+/.test(line)) {
        cur.bullets.push(line.replace(/^\s*(?:[-*+•◦▪–]|\d+[.)])\s+/, ''));
        wrapping = true;
        header = false;
      } else if (wrapping && line.trim()) {
        cur.bullets[cur.bullets.length - 1] += `\n${line.trim()}`; // soft-wrapped bullet or paragraph, until a blank line
      } else if (cur && line.trim()) {
        // A paragraph is a claim too. The bold title line and the dates line
        // are the entry's header, not claims; the header ends at the dates
        // line, so a bold-only line after it is a claim.
        // Dates may sit on the title line: "**Title** (dates)".
        const inline = line.match(/^(?:\*\*|__).+?(?:\*\*|__)\s*[（(]\s*(.+?)\s*[)）]\s*$/)?.[1];
        if (header && isDatesLine(inline ?? line, known)) { header = false; continue; }
        if (header && /^\s*(?:\*\*[^*]+\*\*|__[^_]+__)\s*$/.test(line)) continue;
        cur.bullets.push(line.trim());
        wrapping = true;
        header = false;
      } else wrapping = false;
    }
  }
  return out;
}

// A variant bullet that is not under its own employer in cv.md but reads like a
// bullet under another one moved a claim to a different job. "Reads like" is
// deterministic: the same words (token Jaccard >= 0.8), the same numbers plus
// 70% of the variant's words, or, for 4+ words, only words deleted from it.
// Words here leave out function words.
// Rewording a bullet under its own employer is the fact gate's business.
// ponytail: token overlap, no stemming or synonyms, so a heavy rewrite of a
// moved bullet slips through to the fact gate.
// Function words carry no claim, so adding or dropping one is not a change.
const FUNCTION_WORDS = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'in', 'on', 'at', 'to', 'for', 'by', 'with', 'from', 'as', 'into']);
// A range such as "3-5x" stays one figure.
const words = (b) => normBullet(b).replace(/(\d)\s*[-–]\s*(?=\d)/g, '$1to').split(/[^\p{L}\p{N}%$.]+/u).map((t) => t.replace(/^\.+|\.+$/g, '')).filter(Boolean);
const tokens = (b) => new Set(words(b).filter((t) => !FUNCTION_WORDS.has(t)));
// A bullet read as segments, split where it joins two outcomes ("and", a comma,
// "with", "after"). Each holds its figures (any digit-bearing token: 40%, 2022,
// p95, v3), the words around them, and its "from A to B" pairs. A figure
// belongs to the outcome words of its own segment only, so a neighbour never
// crosses a clause boundary and the order inside a segment does not matter.
// A full stop before a space ends a sentence; one inside 2.5x or $1.2m, or after an abbreviation (U.S., e.g., Sr., vs., Inc.), does not; a lone letter (Plan B.) or a unit (200 ms.) is not one; an ordinary word ("app.") does.
// ponytail: abbreviations are a fixed list, add to it when a real one splits.
const STOP = String.raw`(?:(?<!\b\p{L}(?:\.\p{L}){1,}|\b(?:inc|ltd|corp|co|sr|jr|vs|etc|dr|mr|mrs|st))\.(?=\s+(?![\d$£€]))|(?<=\d[a-z]{0,3}|%)\.(?=\s))`;
const JOINERS = new RegExp(String.raw`[,;!?。]|${STOP}|\b(?:and|while|whilst|plus|as|after|so|because|via|with|resulting in|leading to)\b`, 'iu');
// Whole-bullet sentences use the same full-stop rule, plus ! ? and 。.
const SENTENCES = new RegExp(String.raw`${STOP}|(?<=[!?。])\s+`, 'iu');
// A company suffix followed by a capital starts a new sentence ("for Acme Inc. Built billing tools"); a lowercase word continues it.
const COMPANY_END = /(?<=\b(?:Inc|Ltd|Corp|Co)\.)\s+(?=[A-Z])/;
function segments(b, all) {
  return normBullet(b).split(JOINERS).map((seg) => {
    const s = words(seg);
    const figs = s.filter((t) => /\d/.test(t) && !FUNCTION_WORDS.has(t));
    const after = new Map(figs.map((n) => [n, s[s.indexOf(n) + 1]]).filter(([, w]) => w && !/\d/.test(w) && !FUNCTION_WORDS.has(w)));
    const first = s.findIndex((t) => /\d/.test(t)), last = s.length - 1 - [...s].reverse().findIndex((t) => /\d/.test(t));
    const edge = (ws) => ws.filter((t) => !/\d/.test(t) && !FUNCTION_WORDS.has(t));
    return { s, figs, after, pre: s.slice(0, first), head: edge(s.slice(0, first)), tail: edge(s.slice(last + 1)), near: new Set(s.filter((t) => !/\d/.test(t) && !FUNCTION_WORDS.has(t))),
      // Each endpoint keeps its unit ("5 hours"), so "from 5 hours to 5 minutes" is not a mirror of itself.
      fromTo: [...s.join(' ').matchAll(/\bfrom (\S*\d\S*)(?: (\S+))? to (\S*\d\S*)(?: (\S+))?/g)].map((m) => [[m[1], m[2]], [m[3], FUNCTION_WORDS.has(m[4]) ? undefined : m[4]]]) };
  }).filter((g) => all || g.figs.length);
}
function metricWords(b) {
  const out = new Map();
  for (const g of segments(b)) for (const n of g.figs) out.set(n, new Set([...(out.get(n) ?? []), ...g.near]));
  return out;
}
// The word right after each figure, over bullets ys. A figure followed in x by a
// word that follows a different figure there ("3 engineers" for 12 engineers).
const nextWords = (ys) => {
  const next = new Map();
  for (const y of ys) for (const g of segments(y)) for (const [n, w] of g.after) next.set(n, new Set([...(next.get(n) ?? []), w]));
  return next;
};
const nounSwapped = (x, next) => segments(x).some((g) => [...g.after].some(([n, w]) => next.get(n)?.size && !next.get(n).has(w)
  && [...next].some(([k, other]) => k !== n && other.has(w))));
// "from A to B" in y written as "from B to A" in x, about the same outcome: the
// segments share a word, so "Grew team from 5 to 10" does not clash with an
// unrelated "Cut bugs from 10 to 5".
// Same figure, and the same unit when both name one.
const same = ([n, u], [m, v]) => n === m && (!u || !v || u === v);
// "to Y, up from X" is the pair (X, Y) too, read across the comma.
function moves(b) {
  const all = words(normBullet(b)), text = all.join(' '), near = new Set(all.filter((t) => !/\d/.test(t) && !FUNCTION_WORDS.has(t)));
  const unit = (w) => (w && !FUNCTION_WORDS.has(w) && !['up', 'down', 'from'].includes(w) ? w : undefined);
  const upFrom = [...text.matchAll(/\bto (\S*\d\S*)(?: (\S+))?(?: (?:up|down))? from (\S*\d\S*)(?: (\S+))?/g)]
    .map((m) => ({ pair: [[m[3], unit(m[4])], [m[1], unit(m[2])]], near }));
  return [...segments(b).flatMap((g) => g.fromTo.map((pair) => ({ pair, near: g.near }))), ...upFrom];
}
const reversed = (x, y) => moves(x).some((g) => moves(y).some((h) =>
  same(h.pair[0], g.pair[1]) && same(h.pair[1], g.pair[0]) && [...g.near].some((w) => h.near.has(w))));
// Words that head or trail a bullet ("Managed team of ...", "... for mobile users")
// belong to every figure in its list, so they are not one figure's outcome.
const sharedEnds = (ys) => new Set(ys.flatMap((y) => { const g = segments(y); return g.length ? [...g[0].head, ...g.at(-1).tail] : []; }));
// Every metric in x keeps a word it sits with in y, so a number cannot move
// from one outcome to another whatever joins them ("and", "with", "after").
function metricsKept(x, y) {
  const mx = metricWords(x), my = metricWords(y);
  if (reversed(x, y) || govMoved(x, y) || nounSwapped(x, nextWords([y]))) return false;
  const all = new Set(words(y)), skip = words(x)[0], ends = sharedEnds([y]);
  // A word in y that sits with another outcome there cannot come to this figure.
  return [...mx].every(([n, near]) => my.has(n) && (near.size === 0 || my.get(n).size === 0
    || ([...near].some((w) => my.get(n).has(w)) && [...near].every((w) => w === skip || my.get(n).has(w) || ends.has(w) || !all.has(w)))));
}
// A clause drops the verb governing its figure when the source segment holding
// that figure opens with one (its first word, skipping adverbs, and only if it
// reads as a past-tense verb), the clause lacks it (a verb that opens the bullet carries over to every clause), and its head has words but none of its own (a figure-first clause has no head). A clause
// with a new word ("boosted", "cutting") is a reword, which the fact gate handles.
// It is flagged only when no source segment holding the figure supports it.
// Several bullets are read together, each on its own.
// ponytail: "-ed" or a short irregular list is a heuristic; an "-ed" adjective opening a clause ("advanced") reads as a verb, and an irregular verb not listed is missed.
const IRREGULAR = new Set(['cut', 'led', 'built', 'grew', 'ran', 'won', 'made', 'set', 'drove', 'took', 'gave', 'wrote', 'sold', 'saw', 'hit', 'rebuilt', 'overcame', 'began', 'brought', 'bought', 'kept', 'held', 'met', 'sent', 'spent', 'taught', 'upheld', 'oversaw']);
// ponytail: two verb groups only; add a group when a real reword is flagged.
const GROUPS = [['cut', 'reduced', 'lowered', 'decreased', 'saved'], ['grew', 'increased', 'raised', 'boosted']];
const sameVerb = (a, b) => a === b || GROUPS.some((g) => g.includes(a) && g.includes(b));
const past = (w) => (w && (/ed$/.test(w) || IRREGULAR.has(w)) ? w : undefined), lead = (ws) => ws.filter((w) => !/ly$/.test(w));
// Each segment with a figure and the verb governing it: its own, else the nearest one before it in its sentence, an -ing word ending it (figure-free segments carry it too).
const governed = (t) => t.replace(/[*_`]/g, '').split(SENTENCES).flatMap((u) => u.split(COMPANY_END)).flatMap((u) => { let cur; return segments(u, true).map((h) => { const w = lead(h.s)[0]; cur = past(w) ?? (/ing$/.test(w) ? undefined : cur); return { ...h, verb: cur }; }).filter((h) => h.figs.length); });
const govMoved = (x, y) => {
  const gy = [y].flat().flatMap(governed); // each source bullet on its own: a governor never crosses bullets
  // A variant clause with no verb governing it only dropped a modifier ("Distributed systems" to "Systems").
  // Only a source segment with the same figure and an outcome word in common can veto, and not one that holds the variant's verb itself.
  const metric = (g) => g.figs.filter((f) => !QUALIFIER.test(f)), same = (g, h) => h.figs.includes(metric(g)[0]) && [...g.near].some((w) => h.near.has(w));
  return governed(x).some((g) => g.verb && metric(g).length === 1 && gy.filter((h) => same(g, h)).every((h) => {
    const own = lead(g.head);
    return h.verb && !sameVerb(h.verb, g.verb) && !g.near.has(h.verb) && !h.near.has(g.verb) && own.length > 0 && own.every((t) => h.near.has(t));
  }) && gy.some((h) => same(g, h)));
};
const nums = (t) => [...t].filter((w) => /\d/.test(w)).sort().join(' ');
const within = (a, b) => [...a].every((t) => b.has(t));
function similar(x, y) { // x is the variant bullet: the 70% is of its words
  const a = tokens(x), b = tokens(y);
  const shared = [...a].filter((t) => b.has(t)).length;
  if (shared / (a.size + b.size - shared) >= 0.8) return true;
  return nums(a) !== '' && nums(a) === nums(b) && shared / a.size >= 0.7;
}
// Its own bullet backs a variant bullet that only deletes words from it, or that
// reads like it with the same numbers: a changed metric is not rewording. With
// a number, the deleted-from text must be one clause, so a metric cannot be
// lifted from one outcome onto another ("latency by 30% and costs by 40%").
const clauses = (y) => ungroup(y).split(/[,;]|\b(?:and|while|whilst|plus)\b/);
// A short generic bullet ("Led a team") is inside many others, so deletion-only
// counts as a move from 4 words up, or at any length when it carries a number
// and fits one clause of the other bullet.
const moved = (x, y) => {
  const a = tokens(x);
  return similar(x, y) || (a.size >= 4 && within(a, tokens(y)))
    || (nums(a) !== '' && clauses(y).some((c) => within(a, tokens(c))));
};
// The figures of x read against all of an entry's bullets (ys) at once. Swapped
// when "from A to B" is written the other way round, when a figure sits with a
// word that measures only a different figure there ("staff" for 30% when it
// measures 10%), when the noun right after a figure is another figure's there
// ("3 engineers" for 12 engineers), or when a year or identifier (2022, p95, v3)
// is paired with a figure that cv.md pairs with another figure (v3 with 2023, so
// not with 2022); a bare year merged into a clause is condensing.
const QUALIFIER = /^(?:(?:19|20)\d{2}|[a-z]+\d+[a-z]*)$/;
// A comparative says which way a figure moved: 0 down, 1 up (GROUPS' order); faster and better say neither.
const COMPARED = [['lower', 'fewer', 'less', 'smaller', 'shorter'], ['higher', 'more', 'greater', 'larger', 'longer']];
const verbWay = (verb) => GROUPS.findIndex((g) => g.includes(verb));
// "Reduced latency 30%" or "Achieved 30% lower latency" for "Increased latency by 30%". The variant's verb gives the
// direction, else the comparative right after the figure. Every cv.md segment with that figure and the outcome named
// before it (any outcome word when none is) must go the other way by a known verb, without that comparative.
// ponytail: only verbs in GROUPS and a comparative right after the figure are read, so "lower latency by 30%" slips through to the fact gate.
const BOUND_WORDS = new Set(['more', 'greater', 'higher', 'less', 'fewer', 'lower', 'than', 'exceeding', 'upwards', 'over', 'above', 'under', 'below']);
// With `renamed`, the outcome is one cv.md does not give that figure ("Increased savings 30%" for "Reduced costs 30%"): a claim to review, not a reversal.
const reversedDirection = (x, ys, renamed = false) => {
  const own = ys.flatMap(governed);
  return governed(x).some((g) => g.figs.some((f) => {
    const said = verbWay(g.verb) < 0 ? g.after.get(f) : undefined;
    const way = said ? COMPARED.findIndex((list) => list.includes(said)) : verbWay(g.verb);
    const what = g.head.filter((w) => w !== g.verb && !BOUND_WORDS.has(w)).at(-1);
    const held = own.filter((h) => h.figs.includes(f));
    if (renamed && (!what || held.some((h) => h.near.has(what)))) return false;
    const votes = renamed ? held : held.filter((h) => (what ? h.near.has(what) : [...g.near].some((w) => !BOUND_WORDS.has(w) && h.near.has(w))));
    return way >= 0 && votes.length > 0 && votes.every((h) => !h.near.has(said) && verbWay(h.verb) === 1 - way);
  }));
};
// "more than 30%" for "30%" is a stronger claim, and "less than 5%" a different one, unless cv.md bounds that figure too.
// ponytail: "over" and "under" count in cv.md only, since a variant's "30% over 2 years" is a duration.
const BOUNDS = [
  [/(?<!\bno |\bnot )\b(?:(?:more|greater|higher) than|exceeding|upwards of)\s+(\S*\d[^\s,;]*)/g, (f) => new RegExp(String.raw`\b(?:(?:more|greater|higher) than|exceeding|upwards of|over|above)\s+${f}|${f}\s?\+`)],
  [/\b(?:less|fewer|lower) than\s+(\S*\d[^\s,;]*)/g, (f) => new RegExp(String.raw`\b(?:(?:less|fewer|lower) than|under|below)\s+${f}`)],
];
const newBound = (x, ys) => BOUNDS.some(([said, backs]) => [...x.matchAll(said)].some(([, f]) => {
  const fig = f.replace(/[.+]+$/, ''), holds = ys.filter((y) => tokens(y).has(fig));
  return holds.length > 0 && !holds.some((y) => backs(fig.replace(/[$.*+?^()|[\]{}\\]/g, '\\$&')).test(normBullet(y)));
}));
// Words a negation denies ("Never launched" → launch), past adverbs and articles; "not only" denies nothing.
const NEGATOR = String.raw`\b(?:never|not(?!\s+(?:only|just|merely)\b)|no|zero|without|cannot|\p{L}+n['’]t)(?:\s+|(?<=\b(?:no|zero))-)`;
const DENIED = new RegExp(String.raw`${NEGATOR}(?:(?:\p{L}+ly|yet|been|be|a|an|the|any)\s+)*([\p{L}\p{N}]+)`, 'giu');
// "without losing data" affirms neither word, nor does "avoided downtime".
const AFTER_NEGATOR = new RegExp(String.raw`(?:${NEGATOR}|\b(?:avoid|prevent|eliminat)\p{L}*\s).*$`, 'isu');
const beforeNegator = (b) => b.replace(new RegExp(`${NEGATOR}.*$`, 'isu'), ''); // cv.md's "avoided downtime when we launched" still affirms the launch
const deniedStems = (b) => [...normBullet(b).matchAll(DENIED)].map((m) => stem(m[1]));
const affirmed = (b) => {
  const left = words(b).map(stem);
  for (const w of deniedStems(b)) if (left.includes(w)) left.splice(left.indexOf(w), 1);
  return new Set(left);
};
const metricSwapped = (x, ys) => {
  const mx = metricWords(x), mo = new Map(), together = new Set(), next = nextWords(ys), partners = new Set();
  for (const y of ys) {
    for (const [n, near] of metricWords(y)) mo.set(n, new Set([...(mo.get(n) ?? []), ...near]));
    for (const g of segments(y)) {
      for (const a of g.figs) for (const b of g.figs) { together.add(`${a} ${b}`); if (a !== b) partners.add(a); }
    }
  }
  if (mx.size === 0 || ![...mx.keys()].every((n) => mo.has(n))) return false;
  if (ys.some((y) => reversed(x, y)) || govMoved(x, ys) || reversedDirection(x, ys) || newBound(x, ys)) return true;
  const gs = segments(x);
  if (gs.some((g) => g.figs.some((a) => g.figs.some((b) => a !== b && !together.has(`${a} ${b}`) && partners.has(a) && partners.has(b))))) return true;
  if (nounSwapped(x, next)) return true;
  // The bullet's lead verb is skipped: it carries over to the segments after it.
  // Only a segment with one figure reads its words per figure: with several, only which figures sit together is checked (above).
  const skip = words(x)[0], leads = new Set(ys.map((y) => words(y)[0]));
  // Each occurrence of a figure is read on its own, so a repeated figure ("30%" twice) keeps only the outcome it measured in one place, and shared head words stand in only where the figure occurs once in its own bullet.
  const occ = ys.flatMap((y) => { const gy = segments(y), n = (f) => gy.flatMap((g) => g.figs).filter((x) => x === f).length; return gy.flatMap((g) => g.figs.map((fig) => ({ fig, near: g.near, once: n(fig) === 1, ends: sharedEnds([y]) }))); });
  return gs.some(({ figs, near }) => figs.length === 1 && mo.get(figs[0]).size > 0 && occ.filter((c) => c.fig === figs[0]).every((c) => [...near].some((w) => w !== skip && !c.near.has(w)
    && !(c.once && c.ends.has(w) && [...near].some((v) => v !== skip && !leads.has(v) && c.near.has(v)))
    && occ.some((o) => o !== c && !QUALIFIER.test(o.fig) && o.near.has(w)))));
};
// Most of the words the own entry lacks (3 or more, endings and connectives
// aside) are in one other employer's bullet: a partial reword or an appended
// clause of a claim from there.
const stem = (t) => (t.length > 4 ? t.replace(/(?:ing|ed|es|s)$/, '').replace(/e$/, '') : t);
// A comparative says how a figure moved, not what it measured.
const COMPARATIVE = new Set(['lower', 'higher', 'faster', 'slower', 'better', 'fewer', 'less', 'more', 'greater', 'smaller', 'larger', 'shorter', 'longer']);
const CONNECTIVE = new Set(['across', 'over', 'under', 'through', 'within', 'between', 'using', 'per', 'via', 'that', 'which']);
// A hyphenated term ("cross-functional") is one word here.
const stems = (b) => new Set(words(b.replace(/(\p{L})-(?=\p{L})/gu, '$1')).filter((t) => !FUNCTION_WORDS.has(t) && !CONNECTIVE.has(t)).map(stem));
const borrowed = (b, o, vocab) => {
  const novel = [...stems(b)].filter((t) => !vocab.has(t)), t = stems(o);
  // Two novel words count only inside a bullet of 4 or more, so a short generic clause ("Led a team") is not a move.
  return (novel.length >= 3 || (novel.length === 2 && stems(b).size >= 4)) && novel.filter((w) => t.has(w)).length >= 0.75 * novel.length;
};
// A figure both the own entry and another employer hold moved when its variant
// segment has an outcome word (not the lead verb) the own entry lacks, and the
// other employer's segment with that figure has it too ("Cut costs 30%" for
// "Cut latency 30%" when another job reads "Reduced costs 30%").
const figureMoved = (x, c, own, vocab) => {
  const skip = words(x)[0];
  const theirs = c.bullets.flatMap((o) => segments(o).map((h) => ({ figs: h.figs, near: new Set([...h.near].map(stem)) })));
  return segments(x).some((g) => g.figs.some((f) => !QUALIFIER.test(f) && own.some((o) => tokens(o).has(f))
    && [...g.near].some((w) => w !== skip && !CONNECTIVE.has(w) && !COMPARATIVE.has(w) && !vocab.has(stem(w)) && !own.some((o) => tokens(o).has(w))
      && theirs.some((h) => h.figs.includes(f) && h.near.has(stem(w))))));
};
const jaccard = (x, y) => { const a = tokens(x), b = tokens(y); const s = [...a].filter((t) => b.has(t)).length; return s / (a.size + b.size - s); };
const ownBacks = (x, y) => {
  const a = tokens(x);
  if (!metricsKept(x, y)) return false;
  if (nums(a) === '' ? within(a, tokens(y)) : clauses(y).some((c) => within(a, tokens(c)))) return true;
  return nums(a) === nums(tokens(y)) && similar(x, y);
};
export function attributionProblems(variantText, cvText) {
  cvText = maskMarkdownComments(cvText); // a bullet cv.md keeps in an HTML comment is retired, not evidence (#6792)
  const known = cvDates(cvText);
  const cv = entryBullets(cvText, known);
  const key = (e) => matchKey(e.company, e.dates);
  const out = [];
  for (const v of entryBullets(variantText, known)) {
    // Concurrent roles share a company and dates, so the title tells them apart.
    // An entry cv.md does not have (also reported as `added`) owns no bullet,
    // so a renamed employer cannot carry another's bullet unchecked.
    const sameKey = cv.filter((c) => key(c) === key(v));
    const named = sameKey.filter((c) => normBullet(c.title) === normBullet(v.title));
    const mine = named.length ? named : sameKey;
    if (!named.length && sameKey.length > 1) out.push({ type: 'unverified', detail: `${v.company} (${v.dates}): cv.md has ${sameKey.map((c) => `"${c.title}"`).join(' and ')} on these dates and "${v.title}" is neither: check whose bullets these are` });
    const rest = cv.filter((c) => !mine.includes(c));
    const own = mine.flatMap((c) => c.bullets);
    // An achievement in the title slot is a claim, checked against other
    // entries' bullets only: a title that differs from cv.md is title drift.
    const title = normBullet(v.title ?? '');
    if (title && !mine.some((c) => normBullet(c.title ?? '') === title)) {
      const other = rest.find((c) => c.bullets.some((o) => moved(title, o)));
      if (other) out.push({ type: 'attribution', detail: `${v.company} (${v.dates}): title "${title}" is a bullet under ${other.company} (${other.dates}) in cv.md` });
    }
    const vocab = new Set([...own, ...mine.map((c) => c.title ?? '')].flatMap((o) => [...stems(o)]));
    // The figures own bullets state, as the fact gate reads them: "three" and "3" are one figure.
    const ownFigures = new Set(own.flatMap((o) => [...metricClaims(o)].map((c) => c.split(' ')[0])));
    const claimsOf = (b) => b.split(SENTENCES).flatMap(clauses).flatMap((c) => c.split(/\bbut\b/i));
    const ownParts = own.flatMap(claimsOf), ownSaid = ownParts.map(beforeNegator);
    for (const raw of v.bullets) {
      const flagged = out.length;
      // Dropping "never" is not condensing: a clause affirming a word cv.md denies must be all in a cv.md clause that affirms it, or read more like one.
      const turned = claimsOf(raw).flatMap((c) => [...affirmed(c.replace(AFTER_NEGATOR, ''))].filter((w) => {
        const denies = ownParts.filter((o) => deniedStems(o).includes(w)), affirms = ownSaid.filter((o) => affirmed(o).has(w));
        const near = (os) => Math.max(-1, ...os.map((o) => jaccard(c, o)));
        return !affirms.some((o) => within(tokens(c), tokens(o))) && near(denies) > near(affirms);
      }))[0];
      if (turned) { out.push({ type: 'negation', detail: `${v.company} (${v.dates}): "${normBullet(raw)}" drops the negation cv.md has on "${turned}"` }); continue; }
      // A line, sentence or clause glued onto a bullet can hide a moved claim,
      // so each is checked on its own as well as the whole.
      // Own bullets joined into one: every clause is only its own words.
      const pure = (b) => own.some((o) => ownBacks(b, o) && within(tokens(b), tokens(o))) && !metricSwapped(b, own);
      const ownClauses = clauses(raw.toLowerCase()).map(normBullet).filter(Boolean);
      if (ownClauses.length > 1 && ownClauses.every(pure) && !govMoved(normBullet(raw), own)) continue;
      // Parts also split on words that join two outcomes ("as costs fell"),
      // which clauses() keeps together for the own-bullet subset test.
      // A figure's outcome words are read per segment inside metricSwapped, so the
      // clause parts need no metric check of their own: only the whole text, its lines and sentences.
      const wholes = [raw, ...raw.split('\n'), ...raw.split(SENTENCES)].map(normBullet);
      // A sentence after a company suffix is checked for attribution only: the metric check reads whole sentences.
      const parts = [...wholes, ...raw.replace(/[*_`]/g, '').split(COMPANY_END).map(normBullet), ...clauses(raw.toLowerCase()),
        ...ungroup(raw.toLowerCase()).split(/\b(?:as|after|so|because|via|with|resulting in|leading to)\b/)];
      for (const b of new Set(parts.map(normBullet).filter(Boolean))) {
        // Only its own bullet's words: nothing can have come from elsewhere.
        if (pure(b)) continue;
        // A reword its own entry backs can still be another entry's bullet with
        // one outcome word changed, so it fails when that bullet is the closer match.
        const mine = Math.max(-1, ...own.filter((o) => ownBacks(b, o)).map((o) => jaccard(b, o)));
        // A figure its own entry lacks and another employer holds came from there,
        // whatever words surround it.
        const lacking = [...tokens(b)].filter((t) => /\d/.test(t) && !own.some((o) => tokens(o).has(t)) && !ownFigures.has(t));
        const other = rest.find((c) => (c.bullets.some((o) => (moved(b, o) && jaccard(b, o) > mine) || borrowed(b, o, vocab))
          || lacking.some((n) => c.bullets.some((o) => tokens(o).has(n)))));
        if (other) { out.push({ type: 'attribution', detail: `${v.company} (${v.dates}): "${b}" is under ${other.company} (${other.dates}${key(other) === key(v) ? `, ${other.title}` : ''}) in cv.md, not here` }); break; }
        if (wholes.includes(b) && metricSwapped(b, own)) { out.push({ type: 'metric', detail: `${v.company} (${v.dates}): "${b}" pairs a figure with a different outcome than cv.md` }); break; }
      }
      const shared = out.length === flagged ? rest.find((c) => figureMoved(normBullet(raw), c, own, vocab)) : undefined;
      if (shared) out.push({ type: 'attribution', detail: `${v.company} (${v.dates}): "${normBullet(raw)}" pairs a figure with an outcome ${shared.company} (${shared.dates}) holds in cv.md, not here` });
      if (out.length === flagged && reversedDirection(normBullet(raw), own, true)) out.push({ type: 'unverified', detail: `${v.company} (${v.dates}): "${normBullet(raw)}" moves a figure the other way for an outcome cv.md does not give it: review it before tailoring` });
      // A bullet sharing no word or figure with its own entry (or title) has nothing behind it, and no check above named a source: review it, do not block.
      // ponytail: one shared word excuses it, so a part-new bullet reaches the fact gate instead.
      // A hyphenated term also counts as the attribution checks read it (CI-CD as ci and cd, like cv.md's CI/CD).
      const fresh = stems(raw), ownTokens = new Set([...own, ...mine.map((c) => c.title ?? '')].flatMap((o) => [...tokens(o)]));
      if (out.length === flagged && mine.length && fresh.size && ![...fresh].some((t) => vocab.has(t)) && ![...tokens(raw)].some((t) => !CONNECTIVE.has(t) && ownTokens.has(t))) {
        out.push({ type: 'unverified', detail: `${v.company} (${v.dates}): "${normBullet(raw)}" has no support in cv.md: review it before tailoring` });
      }
    }
  }
  return out;
}

// cv.variants in config/profile.yml maps a variant name to the archetype names
// it serves. Returns [{name, archetypes (normalised), problem?}]; an unreadable
// profile or no key means no mapping, as for cv.max_pages.
const normArchetype = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();
function variantMap(path) {
  let raw;
  try {
    raw = existsSync(path) ? loadYaml(readFileSync(path, 'utf-8'))?.cv?.variants : null;
  } catch { return []; }
  if (raw == null) return [];
  if (typeof raw !== 'object' || Array.isArray(raw)) return [{ name: 'cv.variants', archetypes: [], problem: 'must map a variant name to a list of archetype names' }];
  return Object.entries(raw).map(([name, list]) => {
    const ok = Array.isArray(list) && list.length > 0 && list.every((a) => typeof a === 'string' && a.trim());
    const problem = !ok ? 'must be a non-empty list of archetype names'
      : kebab(name) !== name ? `variant name must be kebab-case (${kebab(name) || '<name>'})` : null;
    return { name, archetypes: Array.isArray(list) ? list.filter((a) => typeof a === 'string' && a.trim()).map(normArchetype) : [], problem };
  });
}

// The variant mapped to an archetype (exact after case and whitespace), or
// null. Two variants claiming it is ambiguous and throws, never picks one.
export function variantForArchetype(archetype, { root: given } = {}) {
  const want = normArchetype(archetype ?? '');
  if (!want) return null;
  const hits = variantMap(given ? getProfilePath(given) : getProfilePath()).filter((e) => !e.problem && e.archetypes.includes(want)).map((e) => e.name);
  if (hits.length > 1) throw new Error(`archetype "${archetype}" is mapped by more than one variant (${hits.join(', ')}) in cv.variants: keep one`);
  return hits[0] ?? null;
}

// No name means cv.md. A named variant that is missing or does not parse
// throws: it never falls back silently.
export function resolveVariant(name, { root = getCareerOpsRoot() } = {}) {
  if (!name) return join(root, 'cv.md');
  const path = join(dirOf(root), `${kebab(name)}.md`);
  if (!existsSync(path)) throw new Error(`CV variant "${name}" not found: expected ${path}`);
  const text = readFileSync(path, 'utf-8');
  const known = cvDatesAt(root);
  if (parseJobs(text, known).length === 0) {
    throw new Error(`CV variant "${name}" could not be parsed: no experience entries found in ${path}`);
  }
  const lost = unparsedJobs(text, known);
  if (lost.length) throw new Error(`CV variant "${name}" could not be parsed: no title or dates found for ${lost.join(', ')} in ${path}`);
  return path;
}

// Problems: parse (no entries, or a present job that did not parse), ambiguous (title comparison unresolved), title (differs from cv.md), added (an entry cv.md
// lacks), facts (claims cv.md does not support), advisory (warn-only phrases and facts). Omitting cv.md content is allowed, so it is not checked.
export function checkVariant(name, { root = getCareerOpsRoot() } = {}) {
  const path = join(dirOf(root), `${kebab(name)}.md`);
  const text = readFileSync(path, 'utf-8');
  const problems = [];
  const known = cvDatesAt(root);
  const entries = parseJobs(text, known);
  const lost = unparsedJobs(text, known);
  if (entries.length === 0) {
    problems.push({ type: 'parse', detail: 'no experience entries could be parsed' });
  } else if (lost.length) {
    problems.push({ type: 'parse', detail: `no title or dates found for ${lost.join(', ')}` });
  } else if (!existsSync(join(root, 'cv.md'))) {
    // Without cv.md every entry would read as added, so nothing is compared (#6792).
    problems.push({ type: 'source', detail: `cv.md not found at ${join(root, 'cv.md')}: this variant could not be checked against it` });
  } else {
    const cvPath = join(root, 'cv.md');
    const cvText = readVisible(cvPath);
    const titles = checkTitles(parseCvExperience(cvText), entries);
    for (const m of titles.mismatches) {
      problems.push({ type: 'title', detail: `${m.company} (${m.dates}): cv.md says "${m.cvTitle}", variant says "${m.tailoredTitle}"` });
    }
    for (const a of titles.ambiguous) {
      problems.push({ type: 'ambiguous', detail: `${a.company} (${a.dates}): titles not compared, cv.md has [${a.cvTitles.join('; ')}], variant has [${a.tailoredTitles.join('; ')}]` });
    }
    // An entry with no cv.md {company, dates} counterpart is an added claim (a new job or rewritten dates).
    for (const e of titles.unmatchedTailored) problems.push({ type: 'added', detail: `${e.company} (${e.dates}): no entry with this company and dates in cv.md` });
    problems.push(...attributionProblems(text, cvText));
    // cv.md alone is the source: article-digest.md must not make a claim valid here.
    const r = verifyFacts(text, { sourcePaths: [cvPath], configPath: join(root, 'config', 'cv-facts.json'), cwd: root, strictSource: true });
    const claims = [...r.invented, ...r.forbidden, ...r.unsupportedFacts.map((f) => f.value ?? JSON.stringify(f))];
    if (claims.length) problems.push({ type: 'facts', detail: `not supported by cv.md: ${claims.join('; ')}` });
    if (r.coverage) problems.push({ type: 'facts', detail: `fact check could not cover this variant: ${r.coverage.message}` });
    // Non-blocking: phrases and facts the gate only warns about.
    const advisory = [...r.warnings, ...r.advisoryFacts.map((f) => f.value ?? JSON.stringify(f))];
    if (advisory.length) problems.push({ type: 'advisory', detail: `advisory only: ${advisory.join('; ')}` });
  }
  return { name: kebab(name), path, problems };
}

export function auditCvVariants({ root: given, profilePath } = {}) {
  const root = given ?? getCareerOpsRoot();
  const dir = dirOf(root);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')).sort() : [];
  return [...files
    .map((f) => {
      const base = f.slice(0, -3);
      // checkVariant reads kebab(base).md, which would be another file or none.
      if (kebab(base) === base) {
        // One unreadable file must not hide the findings for the others.
        try {
          return checkVariant(base, { root });
        } catch (err) {
          return { name: base, path: join(dir, f), problems: [{ type: 'read', detail: `could not be read: ${err.message}` }] };
        }
      }
      return { name: base, path: join(dir, f), problems: [{ type: 'name', detail: `--variant cannot select this name: rename it ${kebab(base) || '<name>'}.md` }] };
    })
    .filter((r) => r.problems.length), ...mappingFindings(profilePath ?? (given ? getProfilePath(given) : getProfilePath()), dir)];
}

// cv.variants entries that name a missing file, are malformed, or claim an
// archetype another variant claims. Warn-only, like the file audit.
function mappingFindings(profilePath, dir) {
  const entries = variantMap(profilePath);
  const owners = new Map();
  for (const e of entries.filter((x) => !x.problem)) for (const a of new Set(e.archetypes)) owners.set(a, [...(owners.get(a) ?? []), e.name]);
  return entries.map((e) => {
    const problems = [];
    if (e.problem) problems.push({ type: 'map-invalid', detail: `cv.variants.${e.name}: ${e.problem}` });
    else {
      if (!existsSync(join(dir, `${e.name}.md`))) problems.push({ type: 'map-missing', detail: `cv.variants.${e.name} maps archetypes but data/cv-variants/${e.name}.md does not exist` });
      for (const a of e.archetypes) {
        if (owners.get(a).length > 1) problems.push({ type: 'map-duplicate', detail: `cv.variants: archetype "${a}" is mapped by ${owners.get(a).join(' and ')}` });
      }
    }
    return { name: e.name, path: profilePath, problems };
  }).filter((r) => r.problems.length);
}
