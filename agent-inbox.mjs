#!/usr/bin/env node

/**
 * agent-inbox.mjs â€” a tiny bridge between *looking at* the pipeline and
 * *acting on* it.
 *
 * career-ops is driven from an AI session, but there's no durable place to drop
 * a request when you're not in one â€” e.g. while glancing at the tracker (or a
 * dashboard) you think "evaluate this URL" or "draft a follow-up for #7". This
 * is that place: an append-only queue the agent drains at the start of a
 * session.
 *
 *   <data root>/data/agent-inbox.md   (CAREER_OPS_INBOX overrides)
 *     - [ ] <stamp> â€” <request>          (pending)
 *     - [x] <stamp> â€” <request> â†’ result: <one line>   (resolved)
 *
 * A request may itself contain "â†’ result:". On a resolved line the last one
 * starts the result; in a pending item it is all request.
 *
 * Fully local-first and human-in-the-loop: nothing here auto-submits. Queued
 * items are *intents* for the agent to action and the user to review. Markdown
 * checklist, no database, no server, no dependencies â€” edit it by hand or via
 * this CLI. A tool (a dashboard, a script, cron) queues through `add`, which
 * takes the lock. The protocol an agent follows is documented in
 * modes/agent-inbox.md.
 *
 * Item numbers are *file positions*, not positions in the pending list: `add`
 * only ever appends, and `resolve` leaves gaps (2, 4, 5) â€” the gaps are the
 * receipt that something was already handled, so a whole batch of resolves can
 * be read off a single `list` without drifting. Note that `delete` and
 * `clear-resolved` remove lines and renumber later items.
 *
 * Usage:
 *   node agent-inbox.mjs add "evaluate https://acme.com/jobs/42"
 *   node agent-inbox.mjs add "follow-up alert: 5 overdue" --supersede "follow-up alert:"
 *   node agent-inbox.mjs list [--all]                 # pending only, or every item
 *   node agent-inbox.mjs resolve 1 [--expect "Acme"] [--result "scored 4.3 â€” report 012"]
 */

import {
  readFileSync, writeFileSync, existsSync, mkdirSync, realpathSync, statSync,
} from 'fs';
import { dirname, join, resolve as resolvePath } from 'path';
import { fileURLToPath } from 'url';
import { canonicalSavePath } from './lib/lock-path.mjs';
import { withPipelineLock } from './pipeline-lock.mjs';
import { appendLedgerRows, writeFileAtomic } from './tracker-utils.mjs';
import { localToday } from './lib/local-today.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';

const CODE_ROOT = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REL = 'data/agent-inbox.md';
// The inbox is user data, so it lives under the data root like every other
// data/ file (learn.mjs reads it from there). It used to be relative to the
// working directory, so a plugin install, whose scripts run from the plugin
// copy, queued items into a folder Claude Code replaces on update.
// CAREER_OPS_INBOX still wins, and a relative value resolves against the
// working directory like the other path overrides.
const INBOX_OVERRIDE = process.env.CAREER_OPS_INBOX?.trim();
const DATA_ROOT = INBOX_OVERRIDE ? null : getCareerOpsRoot();
const PATH = INBOX_OVERRIDE ? resolvePath(INBOX_OVERRIDE) : join(DATA_ROOT, DEFAULT_REL);

const HEADER = [
  '# Agent Inbox',
  '',
  '> **Agent protocol:** at the start of a career-ops session, read this file.',
  '> Run each unchecked item top-to-bottom. After each, mark it `[x]` and append',
  '> `â†’ result: <one line>`. Items that need live user input (a mock, a paste, a',
  '> decision) â†’ ask the user to start them instead of running them.',
  '>',
  '> Nothing here auto-submits â€” queued items are *intents* for you to action and',
  '> the user to review. Appended by hand, by a dashboard, or by agent-inbox.mjs.',
  '',
].join('\n');

// Local date and time, the clock the person queuing the item is looking at.
// toISOString() is UTC, and this stamp carries no zone marker, so a request
// queued at 10:30 on the 18th east of Greenwich read "2026-08-17 20:30".
function stamp(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${localToday(now)} ${p(now.getHours())}:${p(now.getMinutes())}`;
}

function ensureGitignored() {
  // The inbox is personal data. On installs whose .gitignore predates this
  // feature, make sure the default path is ignored so a first `add` can't
  // accidentally commit it. Only manages the default, non-overridden path, and
  // only when the data root is the code checkout: a separate data root (an
  // environment variable, the marker, a plugin install) is not that checkout's
  // working tree, and a plugin copy's .gitignore is not ours to edit. Compare
  // real paths: CAREER_OPS_ROOT may name a symlink to the checkout itself.
  if (!DATA_ROOT) return;
  try {
    if (realpathSync(DATA_ROOT) !== realpathSync(CODE_ROOT)) return;
    const gitignore = join(DATA_ROOT, '.gitignore');
    if (!existsSync(gitignore)) return; // not a git checkout we should touch
    const text = readFileSync(gitignore, 'utf8');
    if (text.split('\n').some((l) => l.trim() === DEFAULT_REL)) return; // already ignored
    writeFileSync(gitignore, text.replace(/\s*$/, '') + `\n${DEFAULT_REL}\n`);
  } catch { /* best effort â€” never block queuing on this */ }
}

function oneLine(s) {
  // markdown-checklist-safe: collapse newlines to a single bullet line while preserving tabs.
  // Pasted text can also hold the invisible line breaks U+2028 and U+2029.
  return String(s ?? '').replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ').trim();
}

// MUST be called with the queue lock held â€” see add(). Creating the file is
// only half of it; the file is not usable until the header is IN it, and that
// is two syscalls, not one.
function ensureFile() {
  // Empty counts as missing: a header that could not be written whole is undone,
  // which leaves an empty file for the next `add` to seed.
  if (existsSync(PATH)) {
    if (statSync(PATH).size > 0) return;
  } else {
    ensureGitignored();
    mkdirSync(dirname(PATH), { recursive: true });
  }
  // The caller holds the lock across this function rather than around its own
  // append alone, because opening the file and writing the header are two
  // syscalls, and between them the file EXISTS and is ZERO BYTES. Measured on
  // Windows, a second process polling existsSync and stat-ing the moment the
  // file appeared saw it at 0 bytes in 303 of 400 rounds.
  //
  // Appended, never written from offset 0, so an item that a writer without the
  // lock put there meanwhile is kept.
  appendLedgerRows(PATH, HEADER, { rollback: 'own' });
}

// Parse the checklist into items, in file order. `num` is the stable 1-based
// item number used by `list` and `resolve` â€” it is the position in the FULL
// list, so resolving an item never renumbers the others. The text is
// `[^\r]*`, not `.*`: a dot also stops at U+2028 and U+2029, which pasted text can
// hold, and the item was lost. web/src/lib/agent-inbox-parse.mjs has to count the
// same items.
function parseItems() {
  if (!existsSync(PATH)) return [];
  const items = [];
  readFileSync(PATH, 'utf8').split('\n').forEach((line, i) => {
    const m = /^- \[([ xX])\]\s*([^\r]*)$/.exec(line.trim());
    if (m) items.push({ num: items.length + 1, line: i, done: m[1].toLowerCase() === 'x', text: m[2] });
  });
  return items;
}

// Replace the queue file with `lines` (see the long note in resolve() for why a
// same-directory temp file and rename, through a symlink, keeping the mode).
// MUST be called with the queue lock held.
function writeQueue(lines) {
  const real = canonicalSavePath(PATH);
  writeFileAtomic(real, lines.join('\n'), { mode: statSync(real).mode & 0o7777 });
}

// The request part of an item's text, without the "<stamp> â€” " prefix `add`
// writes. A hand-written item with no stamp is matched on its whole text.
function requestOf(text) {
  return text.replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} â€” /, '');
}

// Where each "â†’"&W7VÇC¢"–âFW‡F7F'G2Âv—F‚F†R76R&Vf÷&R—Bà¦gVæ7F–öâ&W7VÇDÖ&·2‡FW‡B’°¢&WGW&â²ââçFW‡BæÖF6„ÆÂ‚õÇ2®(i%Ç2§&W7VÇC¢öv’•ÒæÖ‚†Ò’ÓâÒæ–æFW‚“°§Ð ¢òòF–6²VæF–ærÆ–æRæB&V6÷&B—G2&W7VÇBâv—fVâ&W7VÇB—2Çv—2FFVBÂæ@¢òò6â†öÆBæò.(i"&W7VÇC¢"öb—G2÷vââ&WVW7BF†B6öçF–ç2F†RFW‡BvWG0¢òò&FöæR"v†VâæöæRv2v—fVâÂ6òF†RÆ7BöæRöâF†RÆ–æR—2Çv—2F†R&VÂöæRà¦gVæ7F–öâF–6´Æ–æR†Æ–æRÂ&W7VÇB’°¢òòF†RÆ–æRw25"&VÆöæw2gFW"F†R&W7VÇBÂæ÷B&Vf÷&R—Bà¢6öç7B7"ÒÆ–æRæVæG5v—F‚‚uÇ"r’òuÇ"r¢rs°¢6öç7BF–6¶VBÒÆ–æRç&WÆ6R‚õÇ"BòÂrr’ç&WÆ6R‚u²ÒrÂu·…Òr“°¢6öç7Bæ÷FRÒ&W7VÇBç&WÆ6R‚þ(i"ƒóÕÇ2§&W7VÇC¢’öv’ÂrÓâr’ÇÂ‡&W7VÇDÖ&·2‡F–6¶VB’æÆVæwF‚òvFöæRr¢rr“°¢&WGW&âF–6¶VB²†æ÷FRbb(h’&W7VÇC¢G¶æ÷FWÖ’²7#°§Ð ¦gVæ7F–öâ÷B†æÖRÂFVbÒrr’°¢6öç7B¶f—'7EÒÒ÷DÆÂ†æÖR“°¢&WGW&âf—'7BÇÂFVc°§Ð ¢òòWfW'’fÇVRv—fVâf÷"&WVF&ÆRfÆrÂ–â&wb÷&FW"Â–â&÷F‚7VÆÆ–æw3 ¢òòÒÖW‡V7B6ÖVæBÒÖW‡V7CÔ6ÖVâÖF6†–æröæÇ’F†R&&RFö¶VâG&÷VBF†P¢òò6V6öæC¢F†RwV&Bv26¶—VBæBÒ×&W7VÇCÒââæ&V6÷&FVBæ÷F†–ærÂBW†—Bà¢òòâö67W'&Væ6Rv—F‚æòfÇVR––VÆG2rr&F†W"F†â&V–ærG&÷VBÂ6òF†P¢òò6ÆÆW"6â&V¦V7B—C¢&VF–æröæÇ’F†Rf—'7Bö67W'&Væ6Rv÷VÆBæWfW"6VR¢òòÆFW"&&RöæRà¦gVæ7F–öâ÷DÆÂ†æÖR’°¢6öç7BfÆrÒrÒÒr²æÖS°¢6öç7BfÇVW2ÒµÓ°¢&ö6W72æ&wbæf÷$V6‚‚†&rÂ’’Óâ°¢–b†&rç7F'G5v—F‚†G¶fÆwÓÖ’’°¢fÇVW2çW6‚†&rç6Æ–6R†fÆræÆVæwF‚²’“°¢ÒVÇ6R–b†&rÓÓÒfÆr’°¢6öç7BbÒ&ö6W72æ&we¶’²Ó°¢fÇVW2çW6‚‡bbbbç7F'G5v—F‚‚rÒÒr’òb¢rr“°¢Ð¢Ò“°¢&WGW&âfÇVW3°§Ð ¦7–æ2gVæ7F–öâFB‚’°¢òòÒ×7WW'6VFRÇ&Vf—ƒæ—2fÆröbFFÂæ÷B'BöbF†R&WVW7BÂ6ò—B—0¢òòF¶Vâ÷WBöbF†R&wVÖVçG2&Vf÷&RF†W’&R¦ö–æVB–çFòF†R—FVÒFW‡Bâ&÷F€¢òò7VÆÆ–æw2&R&VBF‡&÷Vv‚Æ–"ö6Æ’ÖfÆw2æÖ§2âf÷VæBv—F‚–æFW„öb‚’&Vf÷&RÀ¢òòÒ×7WW'6VFSÓÇ&Vf—ƒæv2¦ö–æVB–çFòF†R&WVW7BFW‡B–ç7FVBÂæBF†P¢òòVæF–ær—FV×2—BæÖVB7F–VBVæF–ærâWfW'’ö67W'&Væ6R—26†V6¶VBæBF¶Và¢òò÷WC²F†Rf—'7BöæRw2&Vf—‚—2W6VBà¢6öç7B&w2Ò&ö6W72æ&wbç6Æ–6Rƒ2“°¢ÆWB§6öâÒfÇ6S°¢f÷"†ÆWB’Ò&w2æÆVæwF‚Ò²’ãÒ²’ÒÒ’°¢–b†&w5¶•ÒÓÓÒrÒÖ§6öâr’²§6öâÒG'VS²&w2ç7Æ–6R†’Â“²Ð¢Ð¢ÆWB7WW'6VFRÒçVÆÃ°¢ÆWBC°¢v†–ÆR‚†BÒ&w2æf–æD–æFW‚‚†&r’Óâ†4fÆr…¶&uÒÂrÒ×7WW'6VFRr’’’ÓÒÓ’°¢6öç7B76VBÒ&w5¶EÒÓÓÒrÒ×7WW'6VFRs°¢6öç7BfÇVRÒ76VBò&w5¶B²Ò¢fÆufÇVR…¶&w5¶EÒÂrÒ×7WW'6VFRr“°¢–b‡fÇVRÓÓÒVæFVf–æVBÇÂfÇVRç7F'G5v—F‚‚rÒÒr’ÇÂfÇVRçG&–Ò‚’’°¢f–Å7G'V7GW&VB†§6öâÂrÒ×7WW'6VFRæVVG2&Vf—‚ÂRærâFB&föÆÆ÷r×WÆW'C¢R÷fW&GVR"Ò×7WW'6VFR&föÆÆ÷r×WÆW'C¢"r“°¢Ð¢òò¶VWF†R&Vf—‚Æ—FW&Ã¢G&–ÖÖ–ær&F–vW7C¢"Fò&F–vW7C¢"v÷VÆBÇ6òÖF6€¢òòæB&W6öÇfRVæF–ær&F–vW7C§‚"à¢7WW'6VFRóóÒfÇVS°¢&w2ç7Æ–6R†BÂ76VBò"¢“°¢Ð¢6öç7BFW‡BÒöæTÆ–æR†&w2æ¦ö–â‚rr’“°¢–b‚FW‡B’f–Å7G'V7GW&VB†§6öâÂvFBæVVG2&WVW7BÂRærâæöFRvVçBÖ–æ&÷‚æÖ§2FB&WfÇVFR‡GG3¢òòâââ"r“°¢òòVæB&F†W"F†â&Ww&—FRâF†—2—2F†RVWVRw26öæ7W'&VçBF‚(	Bç—F†–æp¢òò'Vææ–ær–âF†R&6¶w&÷VæB6âG&÷â—FVÒ–â(	BæB&VB×v†öÆRÖf–ÆRð¢òòw&—FR×v†öÆRÖf–ÆR7–6ÆRÆ÷6W2WfW'’&WVW7BF†BÆæG2&WGvVVâF†RGvòâv—F€¢òò36öæ7W'&VçBFF6ÆÇ2Â†ÆbF†RVWVRfæ—6†VB6–ÆVçFÇ’à¢òð¢òòõ4•‚wV&çFVW2âõôTäBw&—FR—2FöÖ–2&VÆ÷r•Uô%TbÂæBöæP¢òò6†V6¶Æ—7BÆ–æR—2f"VæFW"—BÂ6ò6öæ7W'&VçBVæG2–çFW&ÆVfR–ç7FVBö`¢òò6Æö&&W&–ærât”äDõu2•2äõBõ4•‚ÂæBF†B—2F†Rv†öÆR&V6öâf÷"F†RÆö6°¢òò&VÆ÷s¢v—F‚36öæ7W'&VçBFG2öâv–æF÷w2ÖÆFW7BF†—2G&÷VBW†7FÇ’öæP¢òò—FVÒ‚3#ssr’Â6–ÆVçFÇ’Âv†–6‚—2F†R6ÖRf–ÇW&RF†—2gVæ7F–öâW†—7G2Fð¢òò&VÖ÷fR(	B—B§W7BÖ÷fVBFòF†RöæRÆFf÷&ÒF†RwV&çFVRFöW2æ÷B6÷fW"à¢òð¢òòF†RÆö6²—2F†R&Wòw2W†—7F–æröæR&F†W"F†â6V6öæBÖV6†æ—6Ó¢F†P¢òò6ÖRv—F…—VÆ–æTÆö6¶F†B66âæÖ§2W6W2f÷"66âÖ†—7F÷'’VæG2âGvð¢òòÆö6²–×ÆVÖVçFF–öç2v÷VÆBG&–gBÂæBF†RVæB—26†÷'BVæ÷Vv‚F†@¢òò6W&–Æ—¦–ær—B6÷7G2æ÷F†–æræW‡BFò7væ–ærF†R&ö6W72F†B6ÆÇ2—Bà¢òð¢òòVæDÆVFvW%&÷w2‚’'Vç2”å4”DRF†RÆö6²f÷"Gvò&V6öç3¢—B&VG2F†RÆ7@¢òò'—FRFòFV6–FRv†WF†W"6W&F–æræWvÆ–æR—2æVVFVBÂæB—B7WG2f–ÆV@¢òòVæB&6²FòF†R6—¦R—B&VBâ÷WG6–FRF†RÆö6²Âæ÷F†W"w&—FW"w2—FVÐ¢òò6÷VÆBÆæB–â&WGvVVâæB&RgW6VBöçFòÂ÷"7F÷F†RVæFòà¢òð¢òòF–ÖV÷WD×2—2&—6VBg&öÒF†R6†&VB‡2FVfVÇB&V6W6RF†—2VWVRw2v†öÆP¢òòö–çB—2'W'7G’6öæ7W'&VçBw&—FW'2†F6†&ö&BÂ67&—BÂ7&öâÆÂG&÷ ¢òò—FV×2Böæ6R’ÂæBÆö6²7V—6—F–öâ—2&WG'’Æ÷GFW'’Âæ÷Bf—"VWVRà¢òò6W'f–ærâ†W&FVBv—FW'2—2F†R6÷WöâÖ6öÆÆV7F÷"&ö&ÆVÓ¢äì+t‚…B’&÷VæG2À¢òò6ò36öæ7W'&VçBFG26âæVVBã#&÷VæG2v†–ÆRƒóƒÒöæÇ’ff÷&G0¢òòãâöâF†R6Æ÷rÂ6öçFVæFVBv–æF÷w2ÖÆFW7B'VææW"F†B6†÷'FfÆÂÖ¶W2öæP¢òòv—FW"F–ÖR÷WBæB—G2—FVÒ—2Äõ5BÂF†RW†7B3#ssrG&÷Â&VV&–ær0¢òòÆ÷VBÆö6µF–ÖV÷WDW'&÷"–ç7FVBöb6–ÆVçB÷fW'w&—FRâ¦—GFW"–à¢òò—VÆ–æRÖÆö6²æÖ§27WG2F†R6öÆÆ—6–öâ&FRãg‚'WB—2W‡Æ–6—FÇ’&æ÷B¢òò7W&R#²F†Rf—BÖf÷"×W'÷6R'VFvWBf÷"'W'7B×w&—FRVWVR—2F†R6öçF–æV@¢òòf—‚â32v—fW2ã3sR&÷VæG2öb†VG&ööÒÂvVÆÂ7BF†R†W&Bw2v÷'7B66RÀ¢òòv†–ÆRF†R7&—F–6Â6V7F–öâ—G6VÆb—26–ævÆR7V"ÖÖ–ÆÆ—6V6öæBVæBà¢òð¢òòVç7W&Tf–ÆR‚’—2”å4”DRF†RÆö6²Âæ÷B&Vf÷&R—Bâ6VVF–ærF†Rf–ÆR—2¢òò6†V6²Ö7&VFRÖ–æ—F–Æ—6R6WVVæ6RÂæB'VâVæÆö6¶VB—BÆ÷7B—FV×2F†R6ÖP¢òòv’F†RVæÆö6¶VBVæBF–C¢w&—FW"F†B6rF†Rf–ÆR&WGvVVâF†P¢òò7&VF÷"w2÷Vâ‚’æB—G2w&—FR‚’f÷VæB¦W&ò'—FW2ÂVæFVB—G2—FVÒÂæ@¢òò†B—B÷fW'w&—GFVâ'’F†R†VFW"Âv—F‚WfW'’w&—FW"W†—F–ærâ†öÆF–ærF†P¢òòÆö6²7&÷72F†R6VVBÖ¶W2F†Bv–æF÷rVç&V6†&ÆR&F†W"F†âæ'&÷rà¢òð¢òòÒ×7WW'6VFR—2f÷"66†VGVÆVB¦ö"F†B&R×VWVW2F†R6ÖRÆW'BöâWfW'¢òò'VâÂv†–6‚÷F†W'v—6RÆVfW2öæRVæF–ær6÷’W"'Vââ–ç6–FRF†R6ÖRÆö6²À¢òò&Vf÷&RF†RVæBÂWfW'’TäD”är—FVÒv†÷6R&WVW7B7F'G2v—F‚F†R&Vf—€¢òò—2F–6¶VBv—F‚&W7VÇB6––ær—Bv27WW'6VFVBâF†B—2&Ww&—FRÂ6ò—@¢òòvöW2F‡&÷Vv‚F†R6ÖRFöÖ–2&WÆ6R&W6öÇfR‚’W6W2ÂæBF†RæWr—FVÒ—0¢òò'BöbF†BöæRw&—FRâF–6¶VBf—'7BæBVæFVBgFW"Âf–ÆVBVæ@¢òò†gVÆÂF—6²Â¶–ÆÂ’6Æ÷6VBF†RöÆBÆW'Bv—F‚æòæWvW"öæRVWVVBâv†Và¢òòæ÷F†–ærÖF6†W2F†RVWVR—2æ÷B&Ww&—GFVâæBF†RÆ–âVæB&VÆ÷r—0¢òòÆÂF†B'Vç2à¢òò&W6öÇfVB—FV×2&RæWfW"F÷V6†VBÂæBF†R&Vf—‚—2ÖF6†VBv–ç7BF†P¢òò&WVW7BÂæ÷BF†R7F×Â6òÖ–B×6VçFVæ6RÖVçF–öâFöW2æ÷BÖF6‚à¢6öç7B7WW'6VFVBÒµÓ°¢ÆWBæWtçVÒÒçVÆÃ°¢G'’°¢v—Bv—F…—VÆ–æTÆö6²…D‚Â‚’Óâ°¢Vç7W&Tf–ÆR‚“°¢òò5$Äb–æ&÷‚vWG25$ÄbÆ–æW2Â6òâFFVB—FVÒFöW2æ÷BÆVfR&&RÄbÖöærF†VÒà¢6öç7BVöÂÒ&VDf–ÆU7–æ2…D‚ÂwWFc‚r’æ–æ6ÇVFW2‚uÇ%Æâr’òuÇ%Æâr¢uÆâs°¢6öç7B—FVÒÒÒ²ÒG·7F×‚—Ò(	BG·FW‡GÖ°¢–b‡7WW'6VFRÓÒçVÆÂ’°¢6öç7BÖF6†W2Ò'6T—FV×2‚’æf–ÇFW"‚†—B’Óâ—BæFöæRbb&WVW7Döb†—BçFW‡B’ç7F'G5v—F‚‡7WW'6VFR’“°¢–b†ÖF6†W2æÆVæwF‚’°¢6öç7BÆ–æW2Ò&VDf–ÆU7–æ2…D‚ÂwWFc‚r’ç7Æ—B‚uÆâr“°¢f÷"†6öç7B—BöbÖF6†W2’°¢Æ–æW5¶—BæÆ–æUÒÒF–6´Æ–æR†Æ–æW5¶—BæÆ–æUÒÂw7WW'6VFVB'’æWvW"—FVÒr“°¢7WW'6VFVBçW6‚†—B“°¢Ð¢òòF†RÆ7BVÆVÖVçB—2v†BföÆÆ÷w2F†Rf–æÂæWvÆ–æS¢rrv†VâF†Rf–ÆP¢òòVæG2v—F‚öæRÂVÇ6RâVçFW&Ö–æFVBÆ7BÆ–æRF†BæVVG2—G2÷vâà¢6öç7BF–ÂÒÆ–æW2ç÷‚“°¢–b‡F–Â’Æ–æW2çW6‚†VöÂÓÓÒuÇ%ÆârbbF–ÂæVæG5v—F‚‚uÇ"r’òG·F–ÇÕÇ&¢F–Â“°¢Æ–æW2çW6‚†—FVÒ²VöÂ“°¢w&—FUVWVR†Æ–æW2“°¢æWtçVÒÒ'6T—FV×2‚’æÆVæwFƒ°¢&WGW&ã°¢Ð¢Ð¢VæDÆVFvW%&÷w2…D‚ÂG¶—FV×ÒG¶VöÇÖÂ²&öÆÆ&6³¢v÷vârÂVöÂÒ“°¢æWtçVÒÒ'6T—FV×2‚’æÆVæwFƒ°¢ÒÂ²F–ÖV÷WD×3¢3óÒ“°¢Ò6F6‚†W'"’°¢–b†§6öâ’f–Å7G'V7GW&VB†§6öâÂW'"æÖW76vR“°¢F‡&÷rW'#°¢Ð¢–b†§6öâ’°¢f÷"†6öç7B—Böb7WW'6VFVB’&ö6W72ç7FFW'"çw&—FR†7WW'6VFVB2G¶—BæçV×Ó¢G·&WVW7Döb†—BçFW‡B—ÕÆæ“°¢&ö6W72ç7FF÷WBçw&—FR„¥4ôâç7G&–æv–g’‡²—FVÓ¢æWtçVÒÂ7FFS¢wVæF–ærrÒ’²uÆâr“°¢&WGW&ã°¢Ð¢f÷"†6öç7B—Böb7WW'6VFVB’&ö6W72ç7FF÷WBçw&—FR†7WW'6VFVB2G¶—BæçV×Ó¢G·&WVW7Döb†—BçFW‡B—ÕÆæ“°¢&ö6W72ç7FF÷WBçw&—FR†VWVVC¢G·FW‡GÕÆæ“°§Ð ¢òòÆöö²WöæR—FVÒ'’—G2Ö&6VBf–ÆR×÷6—F–öâçVÖ&W"â&W6öÇfRæWfW"6†ævW0¢òòF†R–æ&÷‚†æòÆö6²Âæòw&—FR’æB&WGW&ç2öæÇ’F†R—FVÒçVÖ&W"æB7FFRÂ6ò¢òò6Æ–VçBFöW2æ÷B†fRFò'6RÆ—7F÷WGWB÷"&VBF†Rv†öÆRVWVRà¦gVæ7F–öâvWB‚’°¢6öç7B§6öâÒ&ö6W72æ&wbæ–æ6ÇVFW2‚rÒÖ§6öâr“°¢6öç7B&rÒ&ö6W72æ&wbç6Æ–6Rƒ2’æf–ÇFW"‚†’ÓâÓÒrÒÖ§6öâr“°¢6öç7BâÒçVÖ&W"‡&u³Ò“°¢–b‡&ræÆVæwF‚ÓÒÇÂçVÖ&W"æ—4–çFVvW"†â’ÇÂâÂ’°¢&WGW&âf–Å7G'V7GW&VB†§6öâÂvWBæVVG2Ö&6VB—FVÒçVÖ&W"‡6VRÆÆ—7EÆ“¢G·&ræ¦ö–â‚rr’ÇÂr†Ö—76–ær’wÖ“°¢Ð¢ÆWB—FV×3°¢G'’°¢—FV×2Ò'6T—FV×2‚“°¢Ò6F6‚†W'"’°¢–b†§6öâ’&WGW&âf–Å7G'V7GW&VB†§6öâÂW'"æÖW76vR“°¢F‡&÷rW'#°¢Ð¢6öç7BF&vWBÒ—FV×5¶âÒÓ°¢–b‚F&vWB’°¢&WGW&âf–Å7G'V7GW&VB†§6öâÂæò—FVÒ2G¶çÒ(	B–æ&÷‚†2G¶—FV×2æÆVæwF‡Ò—FVÒ‡2’â'VâÆÆ—7BÒÖÆÅÆæ“°¢Ð¢6öç7B7FFRÒF&vWBæFöæRòw&W6öÇfVBr¢wVæF–ærs°¢–b†§6öâ’&WGW&â&ö6W72ç7FF÷WBçw&—FR„¥4ôâç7G&–æv–g’‡²—FVÓ¢âÂ7FFRÒ’²uÆâr“°¢&ö6W72ç7FF÷WBçw&—FR†2G¶çÒ²G·F&vWBæFöæRòw‚r¢rwÕÒG·F&vWBçFW‡GÕÆæ“°§Ð ¦gVæ7F–öâf–Å7G'V7GW&VB†§6öâÂ×6r’°¢–b†§6öâ’&ö6W72ç7FFW'"çw&—FR„¥4ôâç7G&–æv–g’‡²W'&÷#¢×6rÒ’²uÆâr“°¢VÇ6R&ö6W72ç7FFW'"çw&—FR†vVçBÖ–æ&÷‚æÖ§3¢G¶×6wÕÆæ“°¢&ö6W72æW†—Bƒ“°§Ð ¦gVæ7F–öâÆ—7B‚’°¢6öç7BÆÂÒ&ö6W72æ&wbæ–æ6ÇVFW2‚rÒÖÆÂr“°¢6öç7B'6VBÒ'6T—FV×2‚“°¢6öç7B—FV×2Ò'6VBæf–ÇFW"‚†—B’ÓâÆÂÇÂ—BæFöæR“°¢–b‚—FV×2æÆVæwF‚’&WGW&â&ö6W72ç7FF÷WBçw&—FR†ÆÂòt–æ&÷‚—2V×G’åÆâr¢tæòVæF–ær—FV×2åÆâr“°¢—FV×2æf÷$V6‚‚†—B’Óâ°¢&ö6W72ç7FF÷WBçw&—FR†Gµ7G&–ær†—BæçVÒ’çE7F'Bƒ"—Òâ²G¶—BæFöæRòw‚r¢rwÕÒG¶—BçFW‡GÕÆæ“°¢Ò“°¢òòW‡Æ–âF†Rv2&F†W"F†âÆWBF†VÒ&VB2F—7Æ’'Vrà¢–b†—FV×2æÆVæwF‚Â'6VBæÆVæwF‚’°¢&ö6W72ç7FF÷WBçw&—FR€¢Æâ‚G·'6VBæÆVæwF‚Ò—FV×2æÆVæwF‡Ò&W6öÇfVB—FVÒ‡2’†–FFVâ(	BçVÖ&W'2&Rf–ÆR÷6—F–öç2Â6òv2&RW‡V7FVC²ÆFVÆWFUÆæBÆ6ÆV"×&W6öÇfVEÆ&VçVÖ&W"ÆFW"—FV×2âÆÆ—7BÒÖÆÅÆ6†÷w2WfW'—F†–ærâ•ÆæÀ¢“°¢Ð§Ð ¢ò¢ ¢¢W‡G&7BF†RF—7Æ–VBF–ÖW7F×æB&WVW7BFW‡Bg&öÒ'6VB6†V6¶Æ—7B—FVÐ¢¢'’7G&—–ærç’6ö×ÆWF–öâ&W7VÇB7Vff—‚æB7Æ—GF–ærF†RÆö6ÂF–ÖW7F×à¢¢&W6öÇfVB—FVÒv—fW2Gvò&WVW7G2ÂWFò—G2Æ7B.(i"&W7VÇC¢"æBWFò—G0¢¢f—'7BâF†W’F–ffW"öæÇ’v†VâF†R&WVW7B6öçF–ç2F†RFW‡BâF†RvV"–æ&÷‚vP¢¢‡vV"÷7&2öÆ–"övVçBÖ–æ&÷‚×'6RæÖ§2’6VæG2F†R&WVW7BWFòF†RÆ7C²âöÆFW ¢¢vV"òÂv†–6‚WFFW26W&FVÇ’g&öÒF†—267&—BÂ6VæG2—BWFòF†Rf—'7Bà¢¢ð¦gVæ7F–öâW‡G&7D—FVÔ–FVçF—G’‡F&vWB’°¢6öç7BÖ&·2ÒF&vWBæFöæRò&W7VÇDÖ&·2‡F&vWBçFW‡B’¢µÓ°¢6öç7BFW‡G2ÒÖ&·2æÆVæwF‚ò¶Ö&·2æB‚Ó’ÂÖ&·5³ÕÒæÖ‚†B’ÓâF&vWBçFW‡Bç6Æ–6RƒÂB’’¢·F&vWBçFW‡EÓ°¢6öç7B7F×ÖF6‚Òõâ…ÆG³GÒÕÆG³'ÒÕÆG³'ÕÇ2µÆG³'Ó¥ÆG³'Ò•Ç2®(	EÇ2¢òæW†V2‡FW‡G5³Ò“°¢&WGW&â°¢F–ÖW7F×¢7F×ÖF6‚ò7F×ÖF6…³Ò¢rrÀ¢&WVW7G3¢FW‡G2æÖ‚‡FW‡B’ÓâFW‡Bç6Æ–6R‡7F×ÖF6‚ò7F×ÖF6…³ÒæÆVæwF‚¢’’À¢Ó°§Ð ¢ò¢ ¢¢6†&VBÆö6¶VBG&ç67F–öâf÷"—FVÒÖçVÖ&W"×WFF–öç2†&W6öÇfVÂ&V÷VæÂFVÆWFV’à¢¢fÆ–FFW2F†RÖ&6VB—FVÒçVÖ&W"Â4Ä’fÆw2ÂW†—7FVæ6RÂæBÒÖW‡V7Fð¢¢ÒÖW‡V7BÖW†7FòÒÖW‡V7B×7F×wV&G2–ç6–FRv—F…—VÆ–æTÆö6¶ÂF†Và¢¢FöÖ–6ÆÇ’&Ww&—FW2F†RVWVRf–ÆRà¢¢ð¦7–æ2gVæ7F–öâ×WFFT—FVÒ†6ÖDæÖRÂ†æFÆW"’°¢6öç7BâÒçVÖ&W"‡&ö6W72æ&we³5Ò“°¢–b‚çVÖ&W"æ—4–çFVvW"†â’ÇÂâÂ’f–Â†G¶6ÖDæÖWÒæVVG2Ö&6VB—FVÒçVÖ&W"‡6VRÆÆ—7EÆ–“° ¢6öç7B÷WF6öÖRÒv—Bv—F…—VÆ–æTÆö6²…D‚Â‚’Óâ°¢6öç7B—FV×2Ò'6T—FV×2‚“°¢6öç7BF&vWBÒ—FV×5¶âÒÓ°¢–b‚F&vWB’°¢6öç7BVæF–ærÒ—FV×2æf–ÇFW"‚†—B’Óâ—BæFöæR’æÆVæwFƒ°¢&WGW&â²W'&÷#¢æò—FVÒ2G¶çÒ(	B–æ&÷‚†2G¶—FV×2æÆVæwF‡Ò—FVÒ‡2’ÂG·VæF–æwÒVæF–ærâ'VâÆÆ—7BÒÖÆÅÆæÓ°¢Ð¢6öç7BW‡V7G2Ò÷DÆÂ‚vW‡V7Br“°¢–b†W‡V7G2æ–æ6ÇVFW2‚rr’’&WGW&â²W'&÷#¢rÒÖW‡V7BæVVG27V'7G&–ærÂRærâÒÖW‡V7B$FæÔf&&W""rÓ°¢6öç7BÖ—76–ærÒW‡V7G2æf–æB‚†W‡V7B’ÓâF&vWBçFW‡BçFôÆ÷vW$66R‚’æ–æ6ÇVFW2†W‡V7BçFôÆ÷vW$66R‚’’“°¢–b†Ö—76–ærÓÒVæFVf–æVB’°¢&WGW&â²W'&÷#¢—FVÒ2G¶çÒFöW2æ÷B6öçF–âÒÖW‡V7BG´¥4ôâç7G&–æv–g’†Ö—76–ær—Ò(	B&VgW6–ærFòG¶6ÖDæÖWÓ¥Æâ2G¶çÓ¢G·F&vWBçFW‡GÖÓ°¢Ð¢6öç7BW†7DW‡V7G2Ò÷DÆÂ‚vW‡V7BÖW†7Br“°¢–b†W†7DW‡V7G2æ–æ6ÇVFW2‚rr’’&WGW&â²W'&÷#¢rÒÖW‡V7BÖW†7BæVVG2F†RW†7BW‡V7FVB&WVW7BFW‡BrÓ°¢6öç7B7GVÄ–FVçF—G’ÒW‡G&7D—FVÔ–FVçF—G’‡F&vWB“°¢6öç7BÖ—6ÖF6‚ÒW†7DW‡V7G2æf–æB‚†W‡V7FVB’Óâ7GVÄ–FVçF—G’ç&WVW7G2æ–æ6ÇVFW2†W‡V7FVB’“°¢–b†Ö—6ÖF6‚ÓÒVæFVf–æVB’°¢&WGW&â²W'&÷#¢—FVÒ2G¶çÒFöW2æ÷BÖF6‚ÒÖW‡V7BÖW†7BG´¥4ôâç7G&–æv–g’†Ö—6ÖF6‚—Ò(	B&VgW6–ærFòG¶6ÖDæÖWÓ¥Æâ2G¶çÓ¢G·F&vWBçFW‡GÖÓ°¢Ð¢6öç7B7F×W‡V7G2Ò÷DÆÂ‚vW‡V7B×7F×r“°¢–b‡7F×W‡V7G2æ–æ6ÇVFW2‚rr’’&WGW&â²W'&÷#¢rÒÖW‡V7B×7F×æVVG2F–ÖW7F×÷"&æöæR"rÓ°¢6öç7B7F×Ö—6ÖF6‚Ò7F×W‡V7G2æf–æB‚†W‡V7FVB’Óâ°¢6öç7BF&vWE7F×ÒW‡V7FVBÓÓÒvæöæRròrr¢W‡V7FVC°¢&WGW&â7GVÄ–FVçF—G’çF–ÖW7F×ÓÒF&vWE7F×°¢Ò“°¢–b‡7F×Ö—6ÖF6‚ÓÒVæFVf–æVB’°¢&WGW&â²W'&÷#¢—FVÒ2G¶çÒFöW2æ÷BÖF6‚ÒÖW‡V7B×7F×G´¥4ôâç7G&–æv–g’‡7F×Ö—6ÖF6‚—Ò(	B&VgW6–ærFòG¶6ÖDæÖWÓ¥Æâ2G¶çÓ¢G·F&vWBçFW‡GÖÓ°¢Ð ¢6öç7BÆ–æW2Ò&VDf–ÆU7–æ2…D‚ÂwWFc‚r’ç7Æ—B‚uÆâr“°¢6öç7B&W7VÇBÒ†æFÆW"‡²âÂF&vWBÂÆ–æW2Ò“°¢–b‡&W7VÇCòæW'&÷"’&WGW&â&W7VÇC° ¢òò&WÆ6RÂFöâwB&Ww&—FR–âÆ6RâF†RÆö6²6W&–Æ—6W2w&—FW'2Â'WBÆ—7F ¢òòæBç—F†–ær&VF–ærF†Rf–ÆR'’†æBFòæ÷BF¶R—BÂæBw&—FTf–ÆU7–æ0¢òòG'Væ6FW2&Vf÷&R—Bw&—FW3¢&VFW"–âF†Bv–æF÷rÂ÷"7&6‚–ç6–FP¢òò—BÂ6VW2VWVRv—F‚—FV×2Ö—76–ærâw&—FUVWVRW6W26ÖRÖF—&V7F÷'’FV× ¢òòf–ÆR&VæÖVB÷fW"F†R&VÂF‚Â¶VW–ærf–ÆRW&Ö—76–öç2à¢w&—FUVWVR†Æ–æW2“°¢&WGW&â²F&vWBÂââç&W7VÇBÓ°¢ÒÂ²F–ÖV÷WD×3¢3óÒ“° ¢–b†÷WF6öÖRæW'&÷"’f–Â†÷WF6öÖRæW'&÷"“°¢&WGW&â²âÂââæ÷WF6öÖRÓ°§Ð ¦7–æ2gVæ7F–öâ&W6öÇfR‚’°¢–b‡&ö6W72æ&we³5ÒÓÓÒrÒÖ†VÇrÇÂ&ö6W72æ&we³5ÒÓÓÒrÖ‚r’°¢fÆ–FFTfÆw2‡&ö6W72æ&wbç6Æ–6Rƒ2’Â²rÒÖW‡V7BrÂrÒÖW‡V7BÖW†7BrÂrÒÖW‡V7B×7F×rÂrÒ×&W7VÇBrÂrÒÖ†VÇrÂrÖ‚uÒÂU4tRÂ°¢fÇVTfÆw3¢²rÒÖW‡V7BrÂrÒÖW‡V7BÖW†7BrÂrÒÖW‡V7B×7F×rÂrÒ×&W7VÇBuÒÀ¢&WV—&T÷W&æC¢G'VRÀ¢Ò“°¢&WGW&ã°¢Ð¢6öç7BâÒçVÖ&W"‡&ö6W72æ&we³5Ò“°¢–b‚çVÖ&W"æ—4–çFVvW"†â’ÇÂâÂ’f–Â‚w&W6öÇfRæVVG2Ö&6VB—FVÒçVÖ&W"‡6VRÆ—7F’r“°¢fÆ–FFTfÆw2‡&ö6W72æ&wbç6Æ–6RƒB’Â²rÒÖW‡V7BrÂrÒÖW‡V7BÖW†7BrÂrÒÖW‡V7B×7F×rÂrÒ×&W7VÇBrÂrÒÖ†VÇrÂrÖ‚uÒÂU4tRÂ°¢fÇVTfÆw3¢²rÒÖW‡V7BrÂrÒÖW‡V7BÖW†7BrÂrÒÖW‡V7B×7F×rÂrÒ×&W7VÇBuÒÀ¢&WV—&T÷W&æC¢G'VRÀ¢Ò“°¢6öç7B÷WF6öÖRÒv—B×WFFT—FVÒ‚w&W6öÇfRrÂ‡²ã¢çVÒÂF&vWBÂÆ–æW2Ò’Óâ°¢–b‡F&vWBæFöæR’&WGW&â²W'&÷#¢—FVÒ2G¶çV×Ò—2Ç&VG’&W6öÇfVB(	B&VgW6–ærFò÷fW'w&—FR—C¥Æâ2G¶çV×Ó¢G·F&vWBçFW‡GÖÓ°¢Æ–æW5·F&vWBæÆ–æUÒÒF–6´Æ–æR†Æ–æW5·F&vWBæÆ–æUÒÂöæTÆ–æR†÷B‚w&W7VÇBr’’“°¢&WGW&â·Ó°¢Ò“°¢–b†÷WF6öÖR’&ö6W72ç7FF÷WBçw&—FR†&W6öÇfVB2G¶÷WF6öÖRæçÓ¢G¶÷WF6öÖRçF&vWBçFW‡GÕÆæ“°§Ð ¦7–æ2gVæ7F–öâ&V÷Vâ‚’°¢–b‡&ö6W72æ&we³5ÒÓÓÒrÒÖ†VÇrÇÂ&ö6W72æ&we³5ÒÓÓÒrÖ‚r’°¢fÆ–FFTfÆw2‡&ö6W72æ&wbç6Æ–6Rƒ2’Â²rÒÖW‡V7BrÂrÒÖW‡V7BÖW†7BrÂrÒÖW‡V7B×7F×rÂrÒÖ†VÇrÂrÖ‚uÒÂU4tRÂ°¢fÇVTfÆw3¢²rÒÖW‡V7BrÂrÒÖW‡V7BÖW†7BrÂrÒÖW‡V7B×7F×uÒÀ¢&WV—&T÷W&æC¢G'VRÀ¢Ò“°¢&WGW&ã°¢Ð¢6öç7BâÒçVÖ&W"‡&ö6W72æ&we³5Ò“°¢–b‚çVÖ&W"æ—4–çFVvW"†â’ÇÂâÂ’f–Â‚w&V÷VâæVVG2Ö&6VB—FVÒçVÖ&W"‡6VRÆ—7F’r“°¢fÆ–FFTfÆw2‡&ö6W72æ&wbç6Æ–6RƒB’Â²rÒÖW‡V7BrÂrÒÖW‡V7BÖW†7BrÂrÒÖW‡V7B×7F×rÂrÒÖ†VÇrÂrÖ‚uÒÂU4tRÂ°¢fÇVTfÆw3¢²rÒÖW‡V7BrÂrÒÖW‡V7BÖW†7BrÂrÒÖW‡V7B×7F×uÒÀ¢&WV—&T÷W&æC¢G'VRÀ¢Ò“°¢6öç7B÷WF6öÖRÒv—B×WFFT—FVÒ‚w&V÷VârÂ‡²ã¢çVÒÂF&vWBÂÆ–æW2Ò’Óâ°¢–b‚F&vWBæFöæR’&WGW&â²W'&÷#¢—FVÒ2G¶çV×Ò—2Ç&VG’VæF–æs¥Æâ2G¶çV×Ó¢G·F&vWBçFW‡GÖÓ°¢6öç7B7"ÒÆ–æW5·F&vWBæÆ–æUÒæVæG5v—F‚‚uÇ"r’òuÇ"r¢rs°¢6öç7B&öG’ÒÆ–æW5·F&vWBæÆ–æUÐ¢ç&WÆ6R‚õÇ"BòÂrr¢ç&WÆ6R‚õâ…Ç2¢ÕÇ2¢•Åµ·……ÕÅÕÇ2¢òÂrC²Òr“°¢Æ–æW5·F&vWBæÆ–æUÒÒ&öG’ç6Æ–6RƒÂ&W7VÇDÖ&·2†&öG’’æÆVæwF‚ò&W7VÇDÖ&·2†&öG’’æB‚Ó’¢&öG’æÆVæwF‚’²7#°¢&WGW&â·Ó°¢Ò“°¢–b†÷WF6öÖR’&ö6W72ç7FF÷WBçw&—FR†&V÷VæVB2G¶÷WF6öÖRæçÓ¢G¶÷WF6öÖRçF&vWBçFW‡GÕÆæ“°§Ð ¦7–æ2gVæ7F–öâ&VÖ÷fR‚’°¢–b‡&ö6W72æ&we³5ÒÓÓÒrÒÖ†VÇrÇÂ&ö6W72æ&we³5ÒÓÓÒrÖ‚r’°¢fÆ–FFTfÆw2‡&ö6W72æ&wbç6Æ–6Rƒ2’Â²rÒÖW‡V7BrÂrÒÖW‡V7BÖW†7BrÂrÒÖW‡V7B×7F×rÂrÒÖ†VÇrÂrÖ‚uÒÂU4tRÂ°¢fÇVTfÆw3¢²rÒÖW‡V7BrÂrÒÖW‡V7BÖW†7BrÂrÒÖW‡V7B×7F×uÒÀ¢&WV—&T÷W&æC¢G'VRÀ¢Ò“°¢&WGW&ã°¢Ð¢6öç7BâÒçVÖ&W"‡&ö6W72æ&we³5Ò“°¢–b‚çVÖ&W"æ—4–çFVvW"†â’ÇÂâÂ’f–Â‚vFVÆWFRæVVG2Ö&6VB—FVÒçVÖ&W"‡6VRÆ—7F’r“°¢fÆ–FFTfÆw2‡&ö6W72æ&wbç6Æ–6RƒB’Â²rÒÖW‡V7BrÂrÒÖW‡V7BÖW†7BrÂrÒÖW‡V7B×7F×rÂrÒÖ†VÇrÂrÖ‚uÒÂU4tRÂ°¢fÇVTfÆw3¢²rÒÖW‡V7BrÂrÒÖW‡V7BÖW†7BrÂrÒÖW‡V7B×7F×uÒÀ¢&WV—&T÷W&æC¢G'VRÀ¢Ò“°¢6öç7B÷WF6öÖRÒv—B×WFFT—FVÒ‚vFVÆWFRrÂ‡²F&vWBÂÆ–æW2Ò’Óâ°¢Æ–æW2ç7Æ–6R‡F&vWBæÆ–æRÂ“°¢&WGW&â·Ó°¢Ò“°¢–b†÷WF6öÖR’&ö6W72ç7FF÷WBçw&—FR†FVÆWFVB2G¶÷WF6öÖRæçÓ¢G¶÷WF6öÖRçF&vWBçFW‡GÕÆæ“°§Ð ¦7–æ2gVæ7F–öâ6ÆV%&W6öÇfVB‚’°¢fÆ–FFTfÆw2‡&ö6W72æ&wbç6Æ–6Rƒ2’Â²rÒÖ†VÇrÂrÖ‚uÒÂU4tR“°¢6öç7B÷WF6öÖRÒv—Bv—F…—VÆ–æTÆö6²…D‚Â‚’Óâ°¢–b‚W†—7G57–æ2…D‚’’&WGW&â²6ÆV&VC¢Ó°¢6öç7BÆ–æW2Ò&VDf–ÆU7–æ2…D‚ÂwWFc‚r’ç7Æ—B‚uÆâr“°¢6öç7B¶WBÒµÓ°¢ÆWB6ÆV&VBÒ°¢f÷"†6öç7BÆ–æRöbÆ–æW2’°¢–b‚õâÒÅ²…·……Ò•ÅÕÇ2¢òçFW7B†Æ–æRçG&–Ò‚’’’°¢6ÆV&VB²³°¢ÒVÇ6R°¢¶WBçW6‚†Æ–æR“°¢Ð¢Ð¢–b†6ÆV&VBâ’w&—FUVWVR†¶WB“°¢&WGW&â²6ÆV&VBÓ°¢ÒÂ²F–ÖV÷WD×3¢3óÒ“°¢&ö6W72ç7FF÷WBçw&—FR†6ÆV&VBG¶÷WF6öÖRæ6ÆV&VGÒ&W6öÇfVB—FVÒ‡2’åÆæ“°§Ð ¦gVæ7F–öâf–Â†×6r’°¢&ö6W72ç7FFW'"çw&—FR†vVçBÖ–æ&÷‚æÖ§3¢G¶×6wÕÆæ“°¢&ö6W72æW†—Bƒ“°§Ð ¦6öç7BU4tRÐ¢uW6vS¥Æâr°¢ræöFRvVçBÖ–æ&÷‚æÖ§2FB&WfÇVFR‡GG3¢òö6ÖRæ6öÒö¦ö'2óC""²Ò×7WW'6VFR'&Vf—‚%Ò²ÒÖ§6öåÕÆâr°¢ræöFRvVçBÖ–æ&÷‚æÖ§2Æ—7B²ÒÖÆÅÕÆâr°¢ræöFRvVçBÖ–æ&÷‚æÖ§2vWBÆãâ²ÒÖ§6öåÕÆâr°¢ræöFRvVçBÖ–æ&÷‚æÖ§2&W6öÇfRÆãâ²ÒÖW‡V7B'7V'7G&–ær%Ò²ÒÖW‡V7BÖW†7B&W†7B&WVW7B%Ò²ÒÖW‡V7B×7F×#Ç7F×ÆæöæSâ%Ò²Ò×&W7VÇB"âââ%ÕÆâr°¢ræöFRvVçBÖ–æ&÷‚æÖ§2&V÷VâÆãâ²ÒÖW‡V7B'7V'7G&–ær%Ò²ÒÖW‡V7BÖW†7B&W†7B&WVW7B%Ò²ÒÖW‡V7B×7F×#Ç7F×ÆæöæSâ%ÕÆâr°¢ræöFRvVçBÖ–æ&÷‚æÖ§2FVÆWFRÆãâ²ÒÖW‡V7B'7V'7G&–ær%Ò²ÒÖW‡V7BÖW†7B&W†7B&WVW7B%Ò²ÒÖW‡V7B×7F×#Ç7F×ÆæöæSâ%ÕÆâr°¢ræöFRvVçBÖ–æ&÷‚æÖ§26ÆV"×&W6öÇfVEÆâr°¢uÆâr°¢tçVÖ&W'2&RÖ&6VBf–ÆR÷6—F–öç3¢Æ—7F6†÷w2v2v†Vâ—FV×2&R&W6öÇfVEÆâr°¢w6ò&F6‚öb&W6öÇfW2öfböæRÆ—7F7F—2Æ–væVC²FVÆWFVæEÆâr°¢v6ÆV"×&W6öÇfVF&VÖ÷fRÆ–æW2æB&VçVÖ&W"ÆFW"—FV×2åÆâr°¢rÒÖW‡V7B&÷'G2VæÆW72F†RF&vWB—FVÒ6öçF–ç2F†B7V'7G&–æråÆâr°¢rÒÖW‡V7BÖW†7B&÷'G2VæÆW72F†RF&vWB—FVÒ&WVW7BÖF6†W2W†7FÇ’åÆâr°¢rÒÖW‡V7B×7F×&÷'G2VæÆW72F†RF&vWB—FVÒF–ÖW7F×ÖF6†W2†÷"&æöæR"’åÆâr°¢rÒ×7WW'6VFR&W6öÇfW2VæF–ær—FV×2v†÷6R&WVW7B7F'G2v—F‚F†R&Vf—‚ÅÆâr°¢wF†VâVWVW2F†RæWröæR†f÷"¦ö"F†B&R×VWVW2F†R6ÖRÆW'B’åÆâr°¢rÒÖ§6öâ&–çG2öæÇ’¥4ôã¢FB&WGW&ç2²&—FVÒ#¤âÂ'7FFR#¢'VæF–ær'ÒÂvWB&WGW&ç5Æâr°¢w²&—FVÒ#¤âÂ'7FFR#¢'VæF–æwÂ'&W6öÇfVB'ÒÂæBW'&÷'2&WGW&â²&W'&÷"#¢"âââ'Òv—F…Æâr°¢vW†—B6öFR†æò÷F†W"–æ&÷‚VçG&–W2’âçVÖ&W'2&R÷6—F–öç2–âöæR–æ&÷‚Âæ÷EÆâr°¢vvÆö&Â–G2åÆâs° ¦6öç7B6ÖBÒ&ö6W72æ&we³%Ó°¦–b†6ÖBÓÓÒvFBr’v—BFB‚“°¦VÇ6R–b†6ÖBÓÓÒvÆ—7Br’Æ—7B‚“°¦VÇ6R–b†6ÖBÓÓÒvvWBr’vWB‚“°¦VÇ6R–b†6ÖBÓÓÒw&W6öÇfRr’v—B&W6öÇfR‚“°¦VÇ6R–b†6ÖBÓÓÒw&V÷Vâr’v—B&V÷Vâ‚“°¦VÇ6R–b†6ÖBÓÓÒvFVÆWFRr’v—B&VÖ÷fR‚“°¦VÇ6R–b†6ÖBÓÓÒv6ÆV"×&W6öÇfVBr’v—B6ÆV%&W6öÇfVB‚“°¦VÇ6R–b†6ÖBÓÓÒVæFVf–æVBÇÂ6ÖBÓÓÒrÒÖ†VÇrÇÂ6ÖBÓÓÒrÖ‚r’&ö6W72ç7FF÷WBçw&—FR…U4tr“°¦VÇ6R°¢òòv÷&BF†B—2æ÷B7V&6öÖÖæB†Ff÷"FF’VWVVBæ÷F†–ærÂ6ò—B×W7@¢òòæ÷BW†—B¢F†R6ÆÆW'2F†B6†V6²F†R7FGW2&VB2'VWVVB"à¢&ö6W72ç7FFW'"çw&—FR†vVçBÖ–æ&÷‚æÖ§3¢Væ¶æ÷vâ6öÖÖæB"G¶6ÖGÒ%ÆâGµU4tWÖ“°¢&ö6W72æW†—Bƒ“°§Ð