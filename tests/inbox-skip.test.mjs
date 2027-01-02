// tests/inbox-skip.test.mjs — skip and undo one Inbox row in pipeline.md (#5269).
//
// The Inbox Skip has one writer, lib/inbox-skip.mjs: the dashboard's `x` and
// `u` keys run it through inbox-skip.mjs, and the web route runs a byte copy
// of it (checked in web/tests/lib/inbox-skip-core.test.mjs), both under the
// pipeline lock. These cases pin the rule, the locked read-modify-write, and
// the CLI's exit statuses the dashboard reads:
// 0 changed, 3 nothing to change, 4 no Pending row with that URL first, 1 other.
import { pass, fail, ROOT, SANDBOX_DATA_ROOT } from './helpers.mjs';
import { refused } from './helpers/refusal.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { execFileSync } from 'child_process';
import { chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs';

console.log('\ninbox-skip — skip and undo one Inbox row in pipeline.md (#5269)');

const check = (label, cond) => (cond ? pass(label) : fail(label));

const ACME = 'https://boards.greenhouse.io/acme/jobs/1';
const BETA = 'https://jobs.lever.co/beta/2';
const DONE = 'https://done.example.com/x';

const ACME_PENDING = `- [ ] ${ACME} | Acme | Staff Engineer | Remote | posted: 2026-08-01`;
const BETA_PENDING = `- [ ] ${BETA} | Beta | Platform Engineer | NYC`;
const BETA_SKIPPED = `- [x] ${BETA} | Beta | Platform Engineer | NYC`;
const BETA_PROCESSED = `- [ ] ${BETA} | Beta | processed duplicate`;

const FIXTURE = [
  '# Pipeline',
  '',
  '## Pending',
  '',
  ACME_PENDING,
  BETA_PENDING,
  '- [x] https://ats.example.com/old | OldCo | Already done',
  '',
  '## Processed',
  '',
  `- [x] ${DONE} | DoneCo | PM`,
  BETA_PROCESSED,
  '',
].join('\n');
const SKIPPED = FIXTURE.replace(BETA_PENDING, BETA_SKIPPED);

try {
  const mod = await import(pathToFileURL(join(ROOT, 'inbox-skip.mjs')).href);
  const { applyInboxSkip, jobUrlFromRest, postingUrl, setInboxSkip, SKIP_EXIT } = mod;
  const lockMod = await import(pathToFileURL(join(ROOT, 'pipeline-lock.mjs')).href);

  // ── the rule (lib/inbox-skip.mjs) ──
  const skipped = applyInboxSkip(FIXTURE, BETA, true);
  check('skip flips only that row, and every other line stays byte-identical',
    skipped.ok && skipped.matched === 1 && skipped.changed === 1 && skipped.text === SKIPPED);
  const undone = applyInboxSkip(SKIPPED, BETA, false);
  check('undo restores the file exactly', undone.ok && undone.changed === 1 && undone.text === FIXTURE);
  const again = applyInboxSkip(SKIPPED, BETA, true);
  check('skipping a skipped row matches it and changes nothing', again.ok && again.matched === 1 && again.changed === 0 && again.text === SKIPPED);
  check('a row under Processed is never flipped', skipped.text.split('\n').includes(BETA_PROCESSED));
  check('a URL only under Processed is unmatched', applyInboxSkip(FIXTURE, DONE, true).error === 'unmatched');

  // #9687: an undo can name the row it closes (the line the Skip wrote), so a
  // second row with the same URL keeps the state the user gave it — and the
  // name still finds the row after another row above it is removed.
  const TWIN = [
    '## Pending', '',
    `- [ ] ${ACME} | Acme | Staff Engineer`,
    `- [x] ${BETA} | Beta | Platform Engineer`,
    `- [ ] ${BETA} | Beta | Platform Engineer (re-posted)`,
    '',
  ].join('\n');
  const TWIN_ROW = `- [x] ${BETA} | Beta | Platform Engineer (re-posted)`;
  const twinClosed = applyInboxSkip(TWIN, BETA, true);
  check('a skip closes only the twin that was open',
    twinClosed.ok && twinClosed.changed === 1 && twinClosed.text.split('\n')[4] === TWIN_ROW
      && twinClosed.text.split('\n')[3] === `- [x] ${BETA} | Beta | Platform Engineer`);
  const twinUndo = applyInboxSkip(twinClosed.text, BETA, false, { row: TWIN_ROW });
  check('an undo naming the row reopens that row and leaves the checked twin checked',
    twinUndo.ok && twinUndo.matched === 1 && twinUndo.changed === 1
      && twinUndo.text.split('\n')[3] === `- [x] ${BETA} | Beta | Platform Engineer`
      && twinUndo.text.split('\n')[4] === `- [ ] ${BETA} | Beta | Platform Engineer (re-posted)`);
  // The undo's write landed but its answer was lost: the retry still names the
  // checked line while the row is unchecked. Identity ignores the checkbox, so
  // the retry matches that row and changes nothing — not `unmatched`.
  const retryUndo = applyInboxSkip(twinUndo.text, BETA, false, { row: TWIN_ROW });
  check('an undo retried after its write landed matches the row and changes nothing',
    retryUndo.ok && retryUndo.matched === 1 && retryUndo.changed === 0
      && retryUndo.text === twinUndo.text);
  check('a Skip names the lines it wrote, as they stand in the returned text',
    twinClosed.ok && twinClosed.rows.length === 1 && twinClosed.rows[0].row === TWIN_ROW
      && twinClosed.rows[0].at === 0);
  // Identical rows: the same URL, company and role once checked by the user and
  // once open. Skip closes the open copy; its handle carries `at`, the ordinal
  // of that line among identical lines, so the undo reopens only that copy.
  const DUP = ['## Pending', '', `- [x] ${BETA} | Beta | Engineer`, `- [ ] ${BETA} | Beta | Engineer`, ''].join('\n');
  const dupSkip = applyInboxSkip(DUP, BETA, true);
  check('a skip over identical rows closes the open copy and names the second',
    dupSkip.ok && dupSkip.changed === 1 && dupSkip.rows.length === 1 && dupSkip.rows[0].at === 1);
  const dupHandle = dupSkip.rows[0];
  const dupUndo = applyInboxSkip(dupSkip.text, BETA, false, { row: dupHandle.row, at: dupHandle.at });
  check('the undo reopens only the copy at that ordinal, not the checked twin',
    dupUndo.ok && dupUndo.changed === 1
      && dupUndo.text.split('\n')[2] === `- [x] ${BETA} | Beta | Engineer`
      && dupUndo.text.split('\n')[3] === `- [ ] ${BETA} | Beta | Engineer`);
  const dupRetry = applyInboxSkip(dupUndo.text, BETA, false, { row: dupHandle.row, at: dupHandle.at });
  check('the undo retry after that stays on the same copy and changes nothing',
    dupRetry.ok && dupRetry.changed === 0 && dupRetry.text === dupUndo.text);
  // `of`: how many identical rows carried that line when the Skip wrote the
  // handle. An identical row added or removed above moves every later ordinal,
  // so the handle can name another copy — or none. A count that no longer
  // matches is refused (stale) before anything is flipped, instead of
  // reopening the wrong copy or answering ok with nothing changed. A retry is
  // unaffected: its own flip does not change how many identical rows there are.
  check('a skip handle carries how many identical rows there are',
    dupHandle.of === 2 && twinClosed.rows[0].of === 1);
  const withAddedTwin = dupSkip.text.split('\n');
  withAddedTwin.splice(2, 0, `- [ ] ${BETA} | Beta | Engineer`);
  const shiftedTwins = withAddedTwin.join('\n');
  check('a twin added above moves the ordinal: the undo with the old count is refused, nothing changes',
    applyInboxSkip(shiftedTwins, BETA, false, { row: dupHandle.row, at: dupHandle.at, of: dupHandle.of }).error === 'stale'
      && applyInboxSkip(shiftedTwins, BETA, false, { row: dupHandle.row, at: dupHandle.at }).ok
      && applyInboxSkip(shiftedTwins, BETA, false, { row: dupHandle.row, at: dupHandle.at }).changed === 1);
  const withoutTwin = dupSkip.text.split('\n').filter((l, i) => i !== 2).join('\n');
  check('a twin removed above is refused too, and the retry with the right count still matches',
    applyInboxSkip(withoutTwin, BETA, false, { row: dupHandle.row, at: dupHandle.at, of: dupHandle.of }).error === 'stale'
      && applyInboxSkip(dupUndo.text, BETA, false, { row: dupHandle.row, at: dupHandle.at, of: dupHandle.of }).ok);
  check('the same handle without its ordinal matches both identical copies',
    applyInboxSkip(dupSkip.text, BETA, false, { row: dupHandle.row }).changed === 2);
  check('a row name that is not a Pending row with that URL is unmatched',
    applyInboxSkip(twinClosed.text, BETA, false, { row: '## Pending' }).error === 'unmatched'
      && applyInboxSkip(twinClosed.text, BETA, false, { row: `- [x] ${BETA} | nobody` }).error === 'unmatched');
  check('the whole-file undo still reopens both twins', applyInboxSkip(twinClosed.text, BETA, false).changed === 2);
  // Reconcile drops the unrelated ACME row above: the twin moves up into the
  // line the skip closed. A saved line number would reopen the twin now; the
  // row text still names the re-posted row.
  const shifted = twinClosed.text.split('\n').filter((line) => !line.startsWith(`- [ ] ${ACME}`)).join('\n');
  check('the row name is not matched by a shifted line (twin stays, re-post opens)',
    applyInboxSkip(shifted, BETA, false, { row: `- [x] ${BETA} | Beta | Platform Engineer` }).changed === 1);
  const shiftedUndo = applyInboxSkip(shifted, BETA, false, { row: TWIN_ROW });
  check('the row name finds the closed row after a reconcile shifted the lines',
    shiftedUndo.ok && shiftedUndo.changed === 1
      && shiftedUndo.text.split('\n')[2] === `- [x] ${BETA} | Beta | Platform Engineer`
      && shiftedUndo.text.split('\n')[3] === `- [ ] ${BETA} | Beta | Platform Engineer (re-posted)`);
  const { skipScope } = await import(pathToFileURL(join(ROOT, 'lib', 'inbox-skip.mjs')).href);
  const scope = skipScope(FIXTURE);
  check('skipScope flags the Pending section rows only: not the heading, not Processed',
    scope.length === FIXTURE.split('\n').length && scope[4] === true && scope[5] === true
      && scope[2] === false && scope[10] === false);

  // A plain checklist file (no Pending heading) gets its first `## Pending`
  // when a Skip appends a row for a posting with none — appendToPipeline adds
  // the heading, it does not move the rows the file already had. Those rows
  // stay in the writer's scope, or the Inbox would list rows it can no longer
  // toggle the moment one Skip lands.
  const PLAIN_THEN_PENDING = ['# Pipeline', '', `- [ ] ${ACME} | Acme | Staff`, '', '## Pending', '', `- [x] ${BETA} | Beta | Platform`, ''].join('\n');
  const plainScope = skipScope(PLAIN_THEN_PENDING);
  check('the rows a plain checklist had above the Pending heading stay in scope (not the heading)',
    plainScope[2] === true && plainScope[6] === true && plainScope[4] === false);
  const plainToggle = applyInboxSkip(PLAIN_THEN_PENDING, ACME, true);
  check('and the Inbox can still toggle them',
    plainToggle.ok && plainToggle.changed === 1
      && plainToggle.text.split('\n')[2] === `- [x] ${ACME} | Acme | Staff`);
  const plainBeyond = ['# Pipeline', '', `- [ ] ${ACME} | Acme | Staff`, '', '## Pending', '', `- [ ] ${BETA} | Beta | Platform`, '', '## Watching', '', `- [ ] ${DONE} | DoneCo | PM`, ''].join('\n');
  check('a row under a section after Pending is still out of scope',
    skipScope(plainBeyond)[10] === false
      && skipScope(plainBeyond)[2] === true
      && applyInboxSkip(plainBeyond, DONE, true).error === 'unmatched');

  // The stored cell carries markdown escapes (scan.mjs sanitizePipelineUrl):
  // a URL with brackets is written `\[` `\]`, longer than the URL itself. The
  // match unescapes the cell, and the length cap applies to the URL, so a
  // 2048-character URL with brackets still matches its own row.
  const BRACKET_URL = 'https://example.com/jobs/[7]';
  const BRACKET_ROW = '- [ ] https://example.com/jobs/\\[7\\] | Acme | Staff';
  const bracketSkip = applyInboxSkip(['## Pending', '', BRACKET_ROW, ''].join('\n'), BRACKET_URL, true);
  check('a row whose stored URL cell is markdown-escaped matches the plain URL',
    bracketSkip.ok && bracketSkip.changed === 1 && jobUrlFromRest(bracketSkip.rows[0].row.replace(/^\s*-\s*\[x\]/, '')) === BRACKET_URL);
  // The Inbox toggle sends the URL it reads from the row, which is the stored
  // spelling: the request is not rewritten, and the row matches it too.
  const inboxSkip = applyInboxSkip(['## Pending', '', BRACKET_ROW, ''].join('\n'), 'https://example.com/jobs/\\[7\\]', true);
  check('the stored spelling the Inbox sends matches the row it came from',
    inboxSkip.ok && inboxSkip.changed === 1);
  const LONG_URL = 'https://example.com/[' + 'a'.repeat(2026) + ']';
  const LONG_ROW = `- [ ] https://example.com/\\[${'a'.repeat(2026)}\\] | Acme | Staff`;
  check('a 2048-character URL with brackets matches its escaped stored row (2050-character cell)',
    LONG_URL.length === 2048 && applyInboxSkip(['## Pending', '', LONG_ROW, ''].join('\n'), LONG_URL, true).changed === 1);

  // A Skip that appended a row and then could not close it takes that row back
  // out: `removeRows` drops the lines named, once each, with their own ending.
  const { removeRows } = await import(pathToFileURL(join(ROOT, 'lib', 'inbox-skip.mjs')).href);
  const appended = ['# Pipeline', '', '## Pending', '', `- [ ] ${ACME} | Acme | Staff`, `- [x] ${BETA} | Beta | Platform`, ''].join('\n');
  const dropped = removeRows(appended, [`- [ ] ${ACME} | Acme | Staff`]);
  check('removeRows drops the appended row and leaves every other line byte-identical',
    dropped.removed === 1 && dropped.text === ['# Pipeline', '', '## Pending', '', `- [x] ${BETA} | Beta | Platform`, ''].join('\n'));
  const droppedNone = removeRows(appended, [`- [ ] ${DONE} | DoneCo | PM`, `${ACME}`]);
  check('a line that is not in the file removes nothing and is not counted',
    droppedNone.removed === 0 && droppedNone.text === appended);
  const crlfDropped = removeRows(`# Pipeline\r\n\r\n## Pending\r\n\r\n- [ ] ${ACME} | Acme | Staff\r\n- [x] ${BETA} | Beta | Platform\r\n`, [`- [ ] ${ACME} | Acme | Staff`]);
  check('a row removed from a CRLF file takes its own CRLF with it',
    crlfDropped.removed === 1 && crlfDropped.text === `# Pipeline\r\n\r\n## Pending\r\n\r\n- [x] ${BETA} | Beta | Platform\r\n`);

  // #8959: the file is rebuilt byte for byte. Choosing one terminator for the
  // whole file rewrote every LF line of a CRLF file on a one-character change.
  const MIXED = `# Pipeline\r\n\r\n## Pending\r\n\r\n- [ ] ${ACME} | Acme | Staff\r\n- [ ] ${BETA} | Beta | Platform\n`;
  const mixed = applyInboxSkip(MIXED, BETA, true);
  check('a mixed-ending file keeps every line ending it had, and only the checkbox changes',
    mixed.ok && mixed.changed === 1
      && mixed.text.replace(`- [x] ${BETA}`, `- [ ] ${BETA}`) === MIXED
      && (mixed.text.match(/\r\n/g) || []).length === (MIXED.match(/\r\n/g) || []).length);
  const LF_ONLY = ['## Pending', '', `- [ ] ${ACME} | Acme | Staff`, `- [ ] ${BETA} | Beta | Platform`, ''].join('\n');
  const lf = applyInboxSkip(LF_ONLY, BETA, true);
  check('an LF-only file stays LF-only', lf.ok && !lf.text.includes('\r'));
  const NO_TRAILING = ['## Pending', '', `- [ ] ${ACME} | Acme | Staff`].join('\n');
  const noTrailing = applyInboxSkip(NO_TRAILING, ACME, true);
  check('a file with no trailing newline does not gain one', noTrailing.ok && !noTrailing.text.endsWith('\n'));
  check('an unknown URL is unmatched', applyInboxSkip(FIXTURE, 'https://nobody.example/jobs/9', true).error === 'unmatched');

  // The dashboard's Inbox lists a row whose URL is a later cell; this rule does not.
  const laterCell = ['## Pending', `- [ ] Acme | ${ACME} | Role`, ''].join('\n');
  check('a row whose URL is not the first cell is unmatched', applyInboxSkip(laterCell, ACME, true).error === 'unmatched');

  // Every row the dashboard's Inbox lists from the shared fixture (the Go
  // reader's expected output) is skippable with the URL the Inbox sends,
  // except the one whose URL is not the first cell: the script exits 4 there.
  const parityDir = join(ROOT, 'dashboard', 'internal', 'data', 'testdata');
  if (existsSync(join(parityDir, 'pending-parity.json'))) {
    const md = readFileSync(join(parityDir, 'pending-parity.md'), 'utf8');
    const listed = JSON.parse(readFileSync(join(parityDir, 'pending-parity.json'), 'utf8'))
      .map((row) => row.url)
      .filter((url) => /^https?:\/\//i.test(url));
    const unmatched = listed.filter((url) => {
      const r = applyInboxSkip(md, url, true);
      return !(r.ok && r.matched === 1 && r.changed === 1);
    });
    check('every http(s) row the dashboard Inbox lists is skippable, except a URL that is not the first cell',
      listed.length > 10 && unmatched.length === 1 && unmatched[0] === 'https://jobs.example.com/acme/103');
  } else {
    pass('dashboard/ not present; the Inbox row-shape check is skipped');
  }

  // scan.mjs stores `[`, `]` and `\` in a URL with a backslash in front. The
  // inboxes send the posting's own URL; a person may paste the cell as stored.
  for (const [stored, own] of [
    [String.raw`https://careers.example.com/\[eng\]/5`, 'https://careers.example.com/[eng]/5'],
    [String.raw`https://careers.example.com/jobs?team\[\]=a\\b`, String.raw`https://careers.example.com/jobs?team[]=a\b`],
  ]) {
    const open = ['## Pending', `- [ ] ${stored} | Acme | Engineer`, BETA_PENDING, ''].join('\n');
    const closed = open.replace('- [ ]', '- [x]');
    for (const target of [own, stored]) {
      check(`skip and undo find ${stored} by ${target}, changing only its checkbox`,
        applyInboxSkip(open, target, true).text === closed && applyInboxSkip(closed, target, false).text === open);
    }
  }

  // One posting's own address can be the stored text of another.
  const twins = ['## Pending', String.raw`- [ ] https://careers.example.com/?q=\\\[a\\\] | Acme | One`,
    String.raw`- [ ] https://careers.example.com/?q=\[a\] | Acme | Two`, ''].join('\n');
  check('skip takes the posting with that address, not one stored under the same text',
    applyInboxSkip(twins, String.raw`https://careers.example.com/?q=\[a\]`, true).text === twins.replace('- [ ]', '- [x]'));

  const trap = `- [ ] ${new URL(`https://evil.example/${BETA}`).href} | Evil | Trap`;
  const trapText = ['## Pending', trap, BETA_PENDING, ''].join('\n');
  const trapResult = applyInboxSkip(trapText, BETA, true);
  check('a URL that is only part of another row\'s URL cell does not match',
    trapResult.ok && trapResult.matched === 1 && trapResult.text === ['## Pending', trap, BETA_SKIPPED, ''].join('\n'));

  const german = ['## Offen', BETA_PENDING, '', '## Verarbeitet', BETA_PROCESSED, ''].join('\n');
  const germanResult = applyInboxSkip(german, BETA, true);
  check('the Pending heading is read in other languages (Offen / Verarbeitet)',
    germanResult.ok && germanResult.changed === 1 && germanResult.text.split('\n').includes(BETA_PROCESSED));

  const tabHeading = ['## Pending', BETA_PENDING, '##\tProcessed', BETA_PROCESSED, ''].join('\n');
  const tabResult = applyInboxSkip(tabHeading, BETA, true);
  check('a `##<tab>` heading ends the Pending section',
    tabResult.ok && tabResult.changed === 1 && tabResult.text.split('\n').includes(BETA_PROCESSED));

  const processedOnly = ['## Processed', BETA_PROCESSED, ''].join('\n');
  check('with no Pending heading, a row under Processed is still never matched',
    applyInboxSkip(processedOnly, BETA, true).error === 'unmatched'
      && applyInboxSkip(processedOnly.replace('- [ ]', '- [x]'), BETA, false).error === 'unmatched');

  const checklist = [BETA_PENDING, '', '## Processed', BETA_PROCESSED, ''].join('\n');
  const checklistResult = applyInboxSkip(checklist, BETA, true);
  check('a file with no Pending heading is a checklist: rows above Processed still match',
    checklistResult.ok && checklistResult.changed === 1
      && checklistResult.text === [BETA_SKIPPED, '', '## Processed', BETA_PROCESSED, ''].join('\n'));

  const crlf = FIXTURE.replace(/\n/g, '\r\n');
  check('CRLF line endings are kept', applyInboxSkip(crlf, BETA, true).text === SKIPPED.replace(/\n/g, '\r\n'));

  for (const [label, raw] of [
    ['a relative path', '../data/pipeline.md'],
    ['a file: URL', 'file:///etc/passwd'],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['credentials', 'https://user:pass@example.com/job'],
    ['an embedded newline', `${ACME}\n- [x] https://evil.example`],
    ['an empty string', ''],
  ]) {
    check(`postingUrl refuses ${label}`, postingUrl(raw) === null && applyInboxSkip(FIXTURE, raw, true).error === 'invalid-url');
  }
  check('postingUrl trims and keeps the URL as written', postingUrl(`  ${ACME}  `) === ACME);

  // ── setInboxSkip: the locked read-modify-write ──
  const TMP = realpathSync(mkdtempSync(join(SANDBOX_DATA_ROOT, 'inbox-skip-')));
  try {
    const file = join(TMP, 'pipeline.md');
    writeFileSync(file, FIXTURE);
    const s1 = await setInboxSkip(file, BETA, true);
    check('setInboxSkip writes the skip', s1.ok && s1.changed === 1 && readFileSync(file, 'utf8') === SKIPPED);
    const s2 = await setInboxSkip(file, BETA, false);
    check('setInboxSkip writes the undo', s2.ok && s2.changed === 1 && readFileSync(file, 'utf8') === FIXTURE);
    check('setInboxSkip leaves no temp file or lock behind', readdirSync(TMP).join(',') === 'pipeline.md');
    check('setInboxSkip reports a missing file as not-found',
      (await setInboxSkip(join(TMP, 'absent.md'), BETA, true)).error === 'not-found');

    // A symlinked pipeline.md stays a link: the skip lands in its target,
    // with the target's mode, as scan.mjs atomicWriteFile writes it.
    const realDir = join(TMP, 'real');
    mkdirSync(realDir);
    const realFile = join(realDir, 'pipeline.md');
    writeFileSync(realFile, FIXTURE);
    chmodSync(realFile, 0o640);
    const link = join(TMP, 'linked.md');
    let linked = true;
    try { symlinkSync(realFile, link); } catch { linked = false; }
    if (linked) {
      const viaLink = await setInboxSkip(link, BETA, true);
      check('a symlinked pipeline.md stays a link, and the skip lands in its target with its mode',
        viaLink.ok && lstatSync(link).isSymbolicLink() && readFileSync(realFile, 'utf8') === SKIPPED
          && (process.platform === 'win32' || (statSync(realFile).mode & 0o777) === 0o640)
          && readdirSync(realDir).join(',') === 'pipeline.md');
      rmSync(link, { force: true });
    } else {
      pass('symlinks are not available here; the symlinked pipeline.md check is skipped');
    }

    const lock = await lockMod.acquirePipelineLock(file);
    try {
      const busy = await setInboxSkip(file, BETA, true, { timeoutMs: 150, retryMs: 20, maxWaitMs: 300 });
      check('a held pipeline lock is reported as busy, and the file is untouched',
        busy.ok === false && busy.error === 'busy' && readFileSync(file, 'utf8') === FIXTURE);
    } finally {
      lock.release();
    }

    // The rename can land and the directory sync still fail. The row is closed
    // on disk then, so the result carries the row it changed together with the
    // error — a plain throw would lose the undo handle, and a retry would find
    // the row already closed (matched 1, changed 0). Needs a directory that
    // refuses to be opened for reading; root and Windows bypass that.
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      const tightDir = join(TMP, 'unsynced');
      mkdirSync(tightDir);
      const tightFile = join(tightDir, 'pipeline.md');
      writeFileSync(tightFile, FIXTURE);
      chmodSync(tightDir, 0o300);
      try {
        const unsynced = await setInboxSkip(tightFile, BETA, true);
        check('a directory that cannot be synced still returns the row it closed, with the error',
          unsynced.ok === true && unsynced.changed === 1 && unsynced.rows.length === 1
            && typeof unsynced.durabilityError === 'string' && unsynced.durabilityError !== ''
            && readFileSync(tightFile, 'utf8') === SKIPPED);
      } finally {
        chmodSync(tightDir, 0o700);
        rmSync(tightDir, { recursive: true, force: true });
      }
    } else {
      pass('the directory can be opened for reading here; the durability check is skipped');
    }

    // ── the CLI the dashboard runs ──
    const runCli = (args, env = {}) => {
      try {
        const stdout = execFileSync(process.execPath, [join(ROOT, 'inbox-skip.mjs'), ...args], {
          cwd: ROOT, encoding: 'utf-8', timeout: 15000, stdio: 'pipe', env: { ...process.env, ...env },
        });
        return { exitCode: 0, stdout, stderr: '' };
      } catch (e) {
        // status is null for a killed child; keep it null so a timeout never reads as exit 1.
        return { exitCode: e.status, signal: e.signal, stdout: (e.stdout || '').toString(), stderr: (e.stderr || '').toString() };
      }
    };
    const reset = () => writeFileSync(file, FIXTURE);
    const read = () => readFileSync(file, 'utf8');

    check('the exit statuses are 3 (nothing to change) and 4 (no such Pending row)',
      SKIP_EXIT.UNCHANGED === 3 && SKIP_EXIT.NOT_PENDING === 4);

    reset();
    const skip = runCli([`--url=${BETA}`, `--pipeline=${file}`]);
    check('the CLI skips the row and exits 0', skip.exitCode === 0 && read() === SKIPPED);
    const skipAgain = runCli([`--url=${BETA}`, `--pipeline=${file}`]);
    check('skipping again exits 3 and writes nothing', skipAgain.exitCode === 3 && read() === SKIPPED);
    const undo = runCli(['--url', BETA, '--undo', '--pipeline', file]);
    check('--undo restores the row and exits 0', undo.exitCode === 0 && read() === FIXTURE);
    const undoAgain = runCli(['--url', BETA, '--undo', '--pipeline', file]);
    check('undoing again exits 3 and writes nothing', undoAgain.exitCode === 3 && read() === FIXTURE);

    for (const [label, target] of [
      ['an unknown URL', 'https://nobody.example/jobs/9'],
      ['a URL only under Processed', DONE],
    ]) {
      reset();
      const r = runCli([`--url=${target}`, `--pipeline=${file}`]);
      check(`${label} exits 4 and writes nothing`, r.exitCode === 4 && /No Pending row/.test(r.stderr) && read() === FIXTURE);
    }
    const laterFile = join(TMP, 'later.md');
    writeFileSync(laterFile, laterCell);
    const later = runCli([`--url=${ACME}`, `--pipeline=${laterFile}`]);
    check('a row whose URL is not the first cell exits 4 and is untouched',
      later.exitCode === 4 && readFileSync(laterFile, 'utf8') === laterCell);

    const missing = runCli([`--url=${BETA}`, `--pipeline=${join(TMP, 'absent.md')}`]);
    check('no pipeline file exits 4 and creates none', missing.exitCode === 4 && !existsSync(join(TMP, 'absent.md')));

    reset();
    const invalid = runCli(['--url=javascript:alert(1)', `--pipeline=${file}`]);
    check('a URL that is not http(s) exits 1 and writes nothing',
      invalid.exitCode === 1 && /must be an http\(s\) posting URL/.test(invalid.stderr) && read() === FIXTURE);
    check('a missing --url exits 1', runCli([`--pipeline=${file}`]).exitCode === 1 && read() === FIXTURE);
    const noValue = runCli(['--url', '--undo', `--pipeline=${file}`]);
    check('--url with no value exits 1 saying it requires a value',
      refused({ status: noValue.exitCode, signal: noValue.signal, stderr: noValue.stderr }, { stderr: '--url requires a value' }) && read() === FIXTURE);
    const typo = runCli([`--url=${BETA}`, '--undoo', `--pipeline=${file}`]);
    check('a mistyped --undo exits 1 naming the flag and does not skip',
      refused({ status: typo.exitCode, signal: typo.signal, stderr: typo.stderr }, { stderr: 'unrecognized flag(s): --undoo' }) && read() === FIXTURE);

    const held = await lockMod.acquirePipelineLock(file);
    try {
      const busy = runCli([`--url=${BETA}`, `--pipeline=${file}`], {
        CAREER_OPS_PIPELINE_LOCK_TIMEOUT_MS: '200',
        CAREER_OPS_PIPELINE_LOCK_RETRY_MS: '20',
        CAREER_OPS_PIPELINE_LOCK_MAX_WAIT_MS: '400',
      });
      check('a held pipeline lock exits 1, says so, and writes nothing',
        busy.exitCode === 1 && /being written by another command/.test(busy.stderr) && read() === FIXTURE);
    } finally {
      held.release();
    }

    // Without --pipeline the file is data/pipeline.md under the data root.
    const dataRoot = join(TMP, 'root');
    mkdirSync(join(dataRoot, 'data'), { recursive: true });
    writeFileSync(join(dataRoot, 'data', 'pipeline.md'), FIXTURE);
    const byRoot = runCli([`--url=${BETA}`], { CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: '' });
    check('the default file is data/pipeline.md under CAREER_OPS_ROOT',
      byRoot.exitCode === 0 && readFileSync(join(dataRoot, 'data', 'pipeline.md'), 'utf8') === SKIPPED);
  } finally {
    rmSync(TMP, { recursive: true, force: true });
  }
} catch (err) {
  fail(`inbox-skip test suite threw: ${err?.message ?? err}`);
}
