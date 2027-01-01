#!/usr/bin/env node

/**
 * agent-inbox.mjs — a tiny bridge between *looking at* the pipeline and
 * *acting on* it.
 *
 * career-ops is driven from an AI session, but there's no durable place to drop
 * a request when you're not in one — e.g. while glancing at the tracker (or a
 * dashboard) you think "evaluate this URL" or "draft a follow-up for #7". This
 * is that place: an append-only queue the agent drains at the start of a
 * session.
 *
 *   <data root>/data/agent-inbox.md   (CAREER_OPS_INBOX overrides)
 *     - [ ] <stamp> — <request>          (pending)
 *     - [x] <stamp> — <request> → result: <one line>   (resolved)
 *
 * A request may itself contain "→ result:". On a resolved line the last one
 * starts the result; in a pending item it is all request.
 *
 * Fully local-first and human-in-the-loop: nothing here auto-submits. Queued
 * items are *intents* for the agent to action and the user to review. Markdown
 * checklist, no database, no server, no dependencies — edit it by hand or via
 * this CLI. A tool (a dashboard, a script, cron) queues through `add`, which
 * takes the lock. The protocol an agent follows is documented in
 * modes/agent-inbox.md.
 *
 * Item numbers are *file positions*, not positions in the pending list: `add`
 * only ever appends, and `resolve` leaves gaps (2, 4, 5) — the gaps are the
 * receipt that something was already handled, so a whole batch of resolves can
 * be read off a single `list` without drifting. Note that `delete` and
 * `clear-resolved` remove lines and renumber later items.
 *
 * Usage:
 *   node agent-inbox.mjs add "evaluate https://acme.com/jobs/42"
 *   node agent-inbox.mjs add "follow-up alert: 5 overdue" --supersede "follow-up alert:"
 *   node agent-inbox.mjs add "mailbox: ..." --once <key>   # skipped if <key> was ever queued
 *                                                 # (keys are kept in <queue file>.once)
 *   node agent-inbox.mjs list [--all]                 # pending only, or every item
 *   node agent-inbox.mjs resolve 1 [--expect "Acme"] [--result "scored 4.3 — report 012"]
 */

import {
  readFileSync, writeFileSync, existsSync, mkdirSync, realpathSync, statSync, truncateSync,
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
  '> `→ result: <one line>`. Items that need live user input (a mock, a paste, a',
  '> decision) → ask the user to start them instead of running them.',
  '>',
  '> Nothing here auto-submits — queued items are *intents* for you to action and',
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
  } catch { /* best effort — never block queuing on this */ }
}

function oneLine(s) {
  // markdown-checklist-safe: collapse newlines to a single bullet line while preserving tabs.
  // Pasted text can also hold the invisible line breaks U+2028 and U+2029.
  return String(s ?? '').replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ').trim();
}

// MUST be called with the queue lock held — see add(). Creating the file is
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
// item number used by `list` and `resolve` — it is the position in the FULL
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

// The request part of an item's text, without the "<stamp> — " prefix `add`
// writes. A hand-written item with no stamp is matched on its whole text.
function requestOf(text) {
  return text.replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} — /, '');
}

// Where each "→ result:" in `text` starts, with the space before it.
function resultMarks(text) {
  return [...text.matchAll(/\s*→\s*result:/gi)].map((m) => m.index);
}

// Tick a pending line and record its result. A given result is always added, and
// can hold no "→ result:" of its own. A request that contains the text gets
// "done" when none was given, so the last one on the line is always the real one.
function tickLine(line, result) {
  // The line's CR belongs after the result, not before it.
  const cr = line.endsWith('\r') ? '\r' : '';
  const ticked = line.replace(/\r$/, '').replace('[ ]', '[x]');
  const note = result.replace(/→(?=\s*result:)/gi, '->') || (resultMarks(ticked).length ? 'done' : '');
  return ticked + (note && ` → result: ${note}`) + cr;
}

function opt(name, def = '') {
  const [first] = optAll(name);
  return first || def;
}

// Every value given for a repeatable flag, in argv order, in both spellings:
// `--expect Acme` and `--expect=Acme`. Matching only the bare token dropped the
// second: the guard was skipped and `--result=...` recorded nothing, at exit 0.
// An occurrence with no value yields '' rather than being dropped, so the
// caller can reject it: reading only the first occurrence would never see a
// later bare one.
function optAll(name) {
  const flag = '--' + name;
  const values = [];
  process.argv.forEach((arg, i) => {
    if (arg.startsWith(`${flag}=`)) {
      values.push(arg.slice(flag.length + 1));
    } else if (arg === flag) {
      const v = process.argv[i + 1];
      values.push(v && !v.startsWith('--') ? v : '');
    }
  });
  return values;
}

async function add() {
  // `--supersede <prefix>` is a flag of `add`, not part of the request, so it is
  // taken out of the arguments before they are joined into the item text. Both
  // spellings are read through lib/cli-flags.mjs. Found with indexOf() before,
  // `--supersede=<prefix>` was joined into the request text instead, and the
  // pending items it named stayed pending. Every occurrence is checked and taken
  // out; the first one's prefix is used.
  const args = process.argv.slice(3);
  let supersede = null;
  let at;
  while ((at = args.findIndex((arg) => hasFlag([arg], '--supersede'))) !== -1) {
    const spaced = args[at] === '--supersede';
    const value = spaced ? args[at + 1] : flagValue([args[at]], '--supersede');
    if (value === undefined || value.startsWith('--') || !value.trim()) {
      fail('--supersede needs a prefix, e.g. add "follow-up alert: 5 overdue" --supersede "follow-up alert:"');
    }
    // Keep the prefix literal: trimming "digest: " to "digest:" would also match
    // and resolve a pending "digest:x".
    supersede ??= value;
    args.splice(at, spaced ? 2 : 1);
  }
  // `--once <key>` makes a retried producer safe: an add whose key was queued
  // before (the item pending, resolved or deleted since) queues nothing. Keys
  // are kept apart from the items, one per line in `<queue>.once` beside the real
  // queue file (so a symlinked queue shares them), and no request or result text
  // can look like one. The check runs inside the lock, with the append.
  let once = null;
  while ((at = args.findIndex((arg) => hasFlag([arg], '--once'))) !== -1) {
    const spaced = args[at] === '--once';
    const value = spaced ? args[at + 1] : flagValue([args[at]], '--once');
    if (value === undefined || !/^[A-Za-z0-9_.:-]{1,128}$/.test(value)) {
      fail('--once needs a key of letters, digits and _ . : - (at most 128)');
    }
    once ??= value;
    args.splice(at, spaced ? 2 : 1);
  }
  const text = oneLine(args.join(' '));
  if (!text) fail('add needs a request, e.g. node agent-inbox.mjs add "evaluate https://..."');
  // Append rather than rewrite. This is the queue's concurrent path — anything
  // running in the background can drop an item in — and a read-whole-file /
  // write-whole-file cycle loses every request that lands between the two. With
  // 30 concurrent `add` calls, half the queue vanished silently.
  //
  // POSIX guarantees an O_APPEND write is atomic below PIPE_BUF, and one
  // checklist line is far under it, so concurrent appends interleave instead of
  // clobbering. WINDOWS IS NOT POSIX, and that is the whole reason for the lock
  // below: with 30 concurrent adds on windows-latest this dropped exactly one
  // item (#2777), silently, which is the same failure this function exists to
  // remove — it just moved to the one platform the guarantee does not cover.
  //
  // The lock is the repo's existing one rather than a second mechanism: the
  // same `withPipelineLock` that scan.mjs uses for scan-history appends. Two
  // lock implementations would drift, and the append is short enough that
  // serializing it costs nothing next to spawning the process that calls it.
  //
  // appendLedgerRows() runs INSIDE the lock for two reasons: it reads the last
  // byte to decide whether a separating newline is needed, and it cuts a failed
  // append back to the size it read. Outside the lock, another writer's item
  // could land in between and be fused onto, or stop the undo.
  //
  // timeoutMs is raised from the shared 8s default because this queue's whole
  // point is bursty concurrent writers (a dashboard, a script, cron all drop
  // items at once), and lock acquisition is a retry lottery, not a fair queue.
  // Serving N herded waiters is the coupon-collector problem: ~N·H(N) rounds,
  // so 30 concurrent adds need ~120 rounds while 8000/80 = 100 only affords
  // ~100. On the slow, contended windows-latest runner that shortfall makes one
  // waiter time out and its item is LOST, the exact #2777 drop, reappearing as
  // a loud LockTimeoutError instead of a silent overwrite. Jitter in
  // pipeline-lock.mjs cuts the collision rate ~6x but is explicitly "not a
  // cure"; the fit-for-purpose budget for a burst-write queue is the contained
  // fix. 30s gives ~375 rounds of headroom, well past the herd's worst case,
  // while the critical section itself is a single sub-millisecond append.
  //
  // ensureFile() is INSIDE the lock, not before it. Seeding the file is a
  // check-create-initialise sequence, and run unlocked it lost items the same
  // way the unlocked append did: a writer that saw the file between the
  // creator's open() and its write() found zero bytes, appended its item, and
  // had it overwritten by the header, with every writer exiting 0. Holding the
  // lock across the seed makes that window unreachable rather than narrow.
  //
  // --supersede is for a scheduled job that re-queues the same alert on every
  // run, which otherwise leaves one pending copy per run. Inside the same lock,
  // before the append, every PENDING item whose request starts with the prefix
  // is ticked with a result saying it was superseded. That is a rewrite, so it
  // goes through the same atomic replace resolve() uses, and the new item is
  // part of that one write. Ticked first and appended after, a failed append
  // (a full disk, a kill) closed the old alert with no newer one queued. When
  // nothing matches the queue is not rewritten and the plain append below is
  // all that runs.
  // Resolved items are never touched, and the prefix is matched against the
  // request, not the stamp, so a mid-sentence mention does not match.
  const superseded = [];
  let duplicate = false;
  await withPipelineLock(PATH, () => {
    ensureFile();
    const real = canonicalSavePath(PATH);
    const oncePath = `${real}.once`;
    const keys = once !== null && existsSync(oncePath) ? readFileSync(oncePath, 'utf8').split(/\r?\n/).filter(Boolean) : [];
    if (keys.includes(once)) {
      duplicate = true;
      return;
    }
    const before = readFileSync(real, 'utf8');
    // A CRLF inbox gets CRLF lines, so an added item does not leave a bare LF among them.
    const eol = before.includes('\r\n') ? '\r\n' : '\n';
    const item = `- [ ] ${stamp()} — ${text}`;
    // The item, the items it supersedes and its --once key land together or not at
    // all: when the key file cannot be replaced, the queue is put back as it was, so a
    // retry neither queues the item twice, nor finds a key for a request that was never
    // queued, nor loses the items it would have superseded. The key file is replaced
    // whole, after the queue write.
    let written = false;
    try {
      if (supersede !== null) {
        const matches = parseItems().filter((it) => !it.done && requestOf(it.text).startsWith(supersede));
        if (matches.length) {
          const lines = before.split('\n');
          for (const it of matches) {
            lines[it.line] = tickLine(lines[it.line], 'superseded by a newer item');
            superseded.push(it);
          }
          // The last element is what follows the final newline: '' when the file
          // ends with one, else an unterminated last line that needs its own.
          const tail = lines.pop();
          if (tail) lines.push(eol === '\r\n' && !tail.endsWith('\r') ? `${tail}\r` : tail);
          lines.push(item + eol);
          writeQueue(lines);
          written = true;
        }
      }
      if (!written) {
        appendLedgerRows(PATH, `${item}${eol}`, { rollback: 'own', eol });
        written = true;
      }
      if (once !== null) writeFileAtomic(oncePath, `${[...keys, once].join('\n')}\n`);
    } catch (err) {
      // appendLedgerRows() undoes its own failed append; what is left to undo is a
      // queue write that the key file did not follow. The new item is then the file's
      // last bytes, so it is cut off first: that needs no free space, and even when the
      // queue cannot be rewritten below, a retry does not queue it twice. Only the
      // item's own bytes are cut, so a line another writer added after it is kept.
      if (written) {
        try {
          const tail = Buffer.from(item + eol, 'utf8');
          const size = statSync(real).size;
          if (size >= tail.length && readFileSync(real).subarray(size - tail.length).equals(tail)) {
            truncateSync(real, size - tail.length);
          }
        } catch { /* the error below says what failed */ }
      }
      if (superseded.length && written) {
        try {
          writeQueue(before.split('\n'));
        } catch {
          process.stderr.write(`agent-inbox.mjs: the ${superseded.length} item(s) --supersede ticked stay ticked\n`);
        }
      }
      throw err;
    }
  }, { timeoutMs: 30_000 });
  if (duplicate) {
    process.stdout.write(`Already queued: ${once}\n`);
    return;
  }
  for (const it of superseded) process.stdout.write(`Superseded #${it.num}: ${requestOf(it.text)}\n`);
  process.stdout.write(`Queued: ${text}\n`);
}

function list() {
  const all = process.argv.includes('--all');
  const parsed = parseItems();
  const items = parsed.filter((it) => all || !it.done);
  if (!items.length) return process.stdout.write(all ? 'Inbox is empty.\n' : 'No pending items.\n');
  items.forEach((it) => {
    process.stdout.write(`${String(it.num).padStart(2)}. [${it.done ? 'x' : ' '}] ${it.text}\n`);
  });
  // Explain the gaps rather than let them read as a display bug.
  if (items.length < parsed.length) {
    process.stdout.write(
      `\n(${parsed.length - items.length} resolved item(s) hidden — numbers are file positions, so gaps are expected; \`delete\` and \`clear-resolved\` renumber later items. \`list --all\` shows everything.)\n`,
    );
  }
}

/**
 * Extract the displayed timestamp and request text from a parsed checklist item
 * by stripping any completion result suffix and splitting the local timestamp.
 * A resolved item gives two requests, up to its last "→ result:" and up to its
 * first. They differ only when the request contains the text. The web inbox page
 * (web/src/lib/agent-inbox-parse.mjs) sends the request up to the last; an older
 * web/, which updates separately from this script, sends it up to the first.
 */
function extractItemIdentity(target) {
  const marks = target.done ? resultMarks(target.text) : [];
  const texts = marks.length ? [marks.at(-1), marks[0]].map((at) => target.text.slice(0, at)) : [target.text];
  const stampMatch = /^(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s*—\s*/.exec(texts[0]);
  return {
    timestamp: stampMatch ? stampMatch[1] : '',
    requests: texts.map((text) => text.slice(stampMatch ? stampMatch[0].length : 0)),
  };
}

/**
 * Shared locked transaction for item-number mutations (`resolve`, `reopen`, `delete`).
 * Validates the 1-based item number, CLI flags, existence, and `--expect` /
 * `--expect-exact` / `--expect-stamp` guards inside `withPipelineLock`, then
 * atomically rewrites the queue file.
 */
async function mutateItem(cmdName, handler) {
  const n = Number(process.argv[3]);
  if (!Number.isInteger(n) || n < 1) fail(`${cmdName} needs a 1-based item number (see \`list\`)`);

  const outcome = await withPipelineLock(PATH, () => {
    const items = parseItems();
    const target = items[n - 1];
    if (!target) {
      const pending = items.filter((it) => !it.done).length;
      return { error: `no item #${n} — inbox has ${items.length} item(s), ${pending} pending. Run \`list --all\`.` };
    }
    const expects = optAll('expect');
    if (expects.includes('')) return { error: '--expect needs a substring, e.g. --expect "Dana-Farber"' };
    const missing = expects.find((expect) => !target.text.toLowerCase().includes(expect.toLowerCase()));
    if (missing !== undefined) {
      return { error: `item #${n} does not contain --expect ${JSON.stringify(missing)} — refusing to ${cmdName}:\n  #${n}: ${target.text}` };
    }
    const exactExpects = optAll('expect-exact');
    if (exactExpects.includes('')) return { error: '--expect-exact needs the exact expected request text' };
    const actualIdentity = extractItemIdentity(target);
    const mismatch = exactExpects.find((expected) => !actualIdentity.requests.includes(expected));
    if (mismatch !== undefined) {
      return { error: `item #${n} does not match --expect-exact ${JSON.stringify(mismatch)} — refusing to ${cmdName}:\n  #${n}: ${target.text}` };
    }
    const stampExpects = optAll('expect-stamp');
    if (stampExpects.includes('')) return { error: '--expect-stamp needs a timestamp or "none"' };
    const stampMismatch = stampExpects.find((expected) => {
      const targetStamp = expected === 'none' ? '' : expected;
      return actualIdentity.timestamp !== targetStamp;
    });
    if (stampMismatch !== undefined) {
      return { error: `item #${n} does not match --expect-stamp ${JSON.stringify(stampMismatch)} — refusing to ${cmdName}:\n  #${n}: ${target.text}` };
    }

    const lines = readFileSync(PATH, 'utf8').split('\n');
    const result = handler({ n, target, lines });
    if (result?.error) return result;

    // Replace, don't rewrite in place. The lock serialises writers, but `list`
    // and anything reading the file by hand do not take it, and writeFileSync
    // truncates before it writes: a reader in that window, or a crash inside
    // it, sees a queue with items missing. writeQueue uses a same-directory temp
    // file renamed over the real path, keeping file permissions.
    writeQueue(lines);
    return { target, ...result };
  }, { timeoutMs: 30_000 });

  if (outcome.error) fail(outcome.error);
  return { n, ...outcome };
}

async function resolve() {
  if (process.argv[3] === '--help' || process.argv[3] === '-h') {
    validateFlags(process.argv.slice(3), ['--expect', '--expect-exact', '--expect-stamp', '--result', '--help', '-h'], USAGE, {
      valueFlags: ['--expect', '--expect-exact', '--expect-stamp', '--result'],
      requireOperand: true,
    });
    return;
  }
  const n = Number(process.argv[3]);
  if (!Number.isInteger(n) || n < 1) fail('resolve needs a 1-based item number (see `list`)');
  validateFlags(process.argv.slice(4), ['--expect', '--expect-exact', '--expect-stamp', '--result', '--help', '-h'], USAGE, {
    valueFlags: ['--expect', '--expect-exact', '--expect-stamp', '--result'],
    requireOperand: true,
  });
  const outcome = await mutateItem('resolve', ({ n: num, target, lines }) => {
    if (target.done) return { error: `item #${num} is already resolved — refusing to overwrite it:\n  #${num}: ${target.text}` };
    lines[target.line] = tickLine(lines[target.line], oneLine(opt('result')));
    return {};
  });
  if (outcome) process.stdout.write(`Resolved #${outcome.n}: ${outcome.target.text}\n`);
}

async function reopen() {
  if (process.argv[3] === '--help' || process.argv[3] === '-h') {
    validateFlags(process.argv.slice(3), ['--expect', '--expect-exact', '--expect-stamp', '--help', '-h'], USAGE, {
      valueFlags: ['--expect', '--expect-exact', '--expect-stamp'],
      requireOperand: true,
    });
    return;
  }
  const n = Number(process.argv[3]);
  if (!Number.isInteger(n) || n < 1) fail('reopen needs a 1-based item number (see `list`)');
  validateFlags(process.argv.slice(4), ['--expect', '--expect-exact', '--expect-stamp', '--help', '-h'], USAGE, {
    valueFlags: ['--expect', '--expect-exact', '--expect-stamp'],
    requireOperand: true,
  });
  const outcome = await mutateItem('reopen', ({ n: num, target, lines }) => {
    if (!target.done) return { error: `item #${num} is already pending:\n  #${num}: ${target.text}` };
    const cr = lines[target.line].endsWith('\r') ? '\r' : '';
    const body = lines[target.line]
      .replace(/\r$/, '')
      .replace(/^(\s*-\s*)\[[xX]\]\s*/, '$1[ ] ');
    lines[target.line] = body.slice(0, resultMarks(body).at(-1)) + cr;
    return {};
  });
  if (outcome) process.stdout.write(`Reopened #${outcome.n}: ${outcome.target.text}\n`);
}

async function remove() {
  if (process.argv[3] === '--help' || process.argv[3] === '-h') {
    validateFlags(process.argv.slice(3), ['--expect', '--expect-exact', '--expect-stamp', '--help', '-h'], USAGE, {
      valueFlags: ['--expect', '--expect-exact', '--expect-stamp'],
      requireOperand: true,
    });
    return;
  }
  const n = Number(process.argv[3]);
  if (!Number.isInteger(n) || n < 1) fail('delete needs a 1-based item number (see `list`)');
  validateFlags(process.argv.slice(4), ['--expect', '--expect-exact', '--expect-stamp', '--help', '-h'], USAGE, {
    valueFlags: ['--expect', '--expect-exact', '--expect-stamp'],
    requireOperand: true,
  });
  const outcome = await mutateItem('delete', ({ target, lines }) => {
    lines.splice(target.line, 1);
    return {};
  });
  if (outcome) process.stdout.write(`Deleted #${outcome.n}: ${outcome.target.text}\n`);
}

async function clearResolved() {
  validateFlags(process.argv.slice(3), ['--help', '-h'], USAGE);
  const outcome = await withPipelineLock(PATH, () => {
    if (!existsSync(PATH)) return { cleared: 0 };
    const lines = readFileSync(PATH, 'utf8').split('\n');
    const kept = [];
    let cleared = 0;
    for (const line of lines) {
      if (/^- \[([xX])\]\s*/.test(line.trim())) {
        cleared++;
      } else {
        kept.push(line);
      }
    }
    if (cleared > 0) writeQueue(kept);
    return { cleared };
  }, { timeoutMs: 30_000 });
  process.stdout.write(`Cleared ${outcome.cleared} resolved item(s).\n`);
}

function fail(msg) {
  process.stderr.write(`agent-inbox.mjs: ${msg}\n`);
  process.exit(1);
}

const USAGE =
  'Usage:\n' +
  '  node agent-inbox.mjs add "evaluate https://acme.com/jobs/42" [--supersede "prefix"] [--once <key>]\n' +
  '  node agent-inbox.mjs list [--all]\n' +
  '  node agent-inbox.mjs resolve <n> [--expect "substring"] [--expect-exact "exact request"] [--expect-stamp "<stamp|none>"] [--result "..."]\n' +
  '  node agent-inbox.mjs reopen <n> [--expect "substring"] [--expect-exact "exact request"] [--expect-stamp "<stamp|none>"]\n' +
  '  node agent-inbox.mjs delete <n> [--expect "substring"] [--expect-exact "exact request"] [--expect-stamp "<stamp|none>"]\n' +
  '  node agent-inbox.mjs clear-resolved\n' +
  '\n' +
  'Numbers are 1-based file positions: `list` shows gaps when items are resolved\n' +
  'so a batch of resolves off one `list` stays aligned; `delete` and\n' +
  '`clear-resolved` remove lines and renumber later items.\n' +
  '--expect aborts unless the target item contains that substring.\n' +
  '--expect-exact aborts unless the target item request matches exactly.\n' +
  '--expect-stamp aborts unless the target item timestamp matches (or "none").\n' +
  '--supersede resolves pending items whose request starts with the prefix,\n' +
  'then queues the new one (for a job that re-queues the same alert).\n' +
  '--once queues nothing when an item with the same key was ever queued\n' +
  '(for a producer that may retry).\n';

const cmd = process.argv[2];
if (cmd === 'add') await add();
else if (cmd === 'list') list();
else if (cmd === 'resolve') await resolve();
else if (cmd === 'reopen') await reopen();
else if (cmd === 'delete') await remove();
else if (cmd === 'clear-resolved') await clearResolved();
else if (cmd === undefined || cmd === '--help' || cmd === '-h') process.stdout.write(USAGE);
else {
  // A word that is not a subcommand (`ad` for `add`) queued nothing, so it must
  // not exit 0: the callers that check the status read 0 as "queued".
  process.stderr.write(`agent-inbox.mjs: unknown command "${cmd}"\n${USAGE}`);
  process.exit(1);
}
