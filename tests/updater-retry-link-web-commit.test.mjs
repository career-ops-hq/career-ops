#!/usr/bin/env node
/**
 * updater-retry-link-web-commit.test.mjs — a second run of `apply
 * --include-web` is linked to the first run's backup when the first run died
 * before it recorded its web/ commit (#3269).
 *
 * A run records the commit it left HEAD on (its installed ref) so that the
 * same command run again is linked to its backup, and rollback goes back to
 * before the update. The web/ commit is recorded only once the web/ step has
 * returned. A run killed after that commit was made and kept (during cleanup,
 * where recover-web finishes it, or while the dashboard was starting) left the
 * ref on the core commit, one below where the retry starts: the retry was then
 * a rollback point of its own, and rollback "restored" the state after the
 * update. linkRetryBackup now reads the same fact from the commit graph.
 *
 * Section 1 checks linkRetryBackup against a plain git repository, with the
 * commits a user could make that must not pass for the update's own. Section 2
 * runs the sequence through the CLI on the fixture the other web/ update
 * end-to-end tests use (tests/helpers/web-update-fixture.mjs). A first run that
 * recorded no commit, and a lookup git could not finish, go through the CLI in
 * tests/updater-retry-link-lookup.test.mjs, so neither suite nears the time limit.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';
import { expectedBackupRefusal, expectedHeadRefusal, linkRetryBackup, targetRefForBackup, updateCommitMessage } from '../update-system.mjs';
import { RUN_TRAILER } from '../lib/update-web.mjs';
import { fail, makeUpdaterRepo, pass, rmSync, sealProcessGitEnv } from './helpers.mjs';
import { fixtureBase, createUpstreamFixture } from './helpers/web-update-fixture.mjs';

sealProcessGitEnv();

console.log('\n🧪 web/ update: a retry that starts on a web/ commit its run never recorded');

// ── 1. linkRetryBackup, on the commit graph ─────────────────────
{
  const { dir, g, ctx } = makeUpdaterRepo({ prefix: 'co-retry-link-web-' });
  try {
    const put = (file, text) => {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    const commit = (message) => {
      g('add', '-A');
      g('commit', '-q', '-m', message);
      return g('rev-parse', 'HEAD');
    };
    const signed = (subject) => `${subject}\n\n${RUN_TRAILER}run-20260901T120000Z-a1b2c3`;
    put('core.txt', 'core 1\n');
    put('web/a.ts', 'web 1\n');
    const c0 = commit('installed');
    // The release: its own core and web/.
    g('checkout', '-q', '-b', 'release');
    put('core.txt', 'core 2\n');
    put('web/a.ts', 'web 2\n');
    const target = commit('the release');
    g('checkout', '-q', 'main');

    const name = (n) => `backup-pre-update-1.2.3-2026090${n}T120000Z`;
    // A backup taken at `at`, paired with the target; `installed` is where its run's installed ref was left.
    const backup = (n, at, installed = '') => {
      g('branch', name(n), at);
      g('update-ref', targetRefForBackup(name(n)), target);
      if (installed) g('update-ref', `refs/backup-pre-update-installed/${name(n)}`, installed);
      return name(n);
    };
    const drop = (branch) => {
      g('branch', '-D', branch);
      g('update-ref', '-d', targetRefForBackup(branch));
    };
    const linkOf = (branch) => g('for-each-ref', '--format=%(refname)', `refs/backup-pre-update-continues/${branch}/`);
    // A retry that starts at `at`: what it is linked to, and its backup removed again.
    const retryFrom = (n, at) => {
      const branch = backup(n, at);
      const linked = linkRetryBackup(branch, target, ctx);
      const ref = linkOf(branch);
      if (ref) g('update-ref', '-d', ref);
      drop(branch);
      return linked;
    };

    // The first run: its core commit, then its web/ commit on top. It died
    // before recording the web/ commit, so its installed ref names the core one.
    put('core.txt', 'core 2\n');
    const core = commit(updateCommitMessage('2', [], target));
    put('web/a.ts', 'web 2\n');
    const web = commit(signed('chore: auto-update system files to v2: web/ 1 -> 2'));
    const first = backup(1, c0, core);

    const second = backup(2, web);
    if (linkRetryBackup(second, target, ctx) === first && linkOf(second) === `refs/backup-pre-update-continues/${second}/${first}`) {
      pass('a retry that starts on the update\'s own web/ commit, made right on the commit the first run recorded: linked to the first run\'s backup');
    } else fail(`retry from an unrecorded web/ commit linked to ${linkOf(second) || 'nothing'}`);
    if (linkOf(second)) g('update-ref', '-d', linkOf(second));
    drop(second);

    // Commits that are not that one. Each is made on the core commit, or names it.
    const tree = (mutate) => {
      g('checkout', '-q', '-f', '--detach', core);
      g('reset', '-q', '--hard', core);
      g('clean', '-q', '-f', '-d');
      mutate();
      g('add', '-A');
      return g('write-tree');
    };
    const on = (parent, treeId, message) => g('commit-tree', treeId, '-p', parent, '-m', message);
    const webTree = tree(() => put('web/a.ts', 'web 2\n'));
    const unsigned = on(core, webTree, 'web/ brought to the release by hand');
    const beyondWeb = on(core, tree(() => { put('web/a.ts', 'web 2\n'); put('notes.md', 'mine\n'); }), signed('a commit that also changes a file outside web/'));
    const otherWeb = on(core, tree(() => put('web/a.ts', 'web 1, put back\n')), signed('chore: roll back web/'));
    const usersFirst = on(core, tree(() => put('notes.md', 'mine\n')), 'a commit of the user\'s');
    const afterUsers = on(usersFirst, tree(() => { put('notes.md', 'mine\n'); put('web/a.ts', 'web 2\n'); }), signed('chore: web/ on top of the user\'s commit'));
    const onTop = on(web, tree(() => { put('web/a.ts', 'web 2\n'); put('notes.md', 'mine\n'); }), 'a commit of the user\'s after the update');
    g('checkout', '-q', '-f', 'main');
    g('clean', '-q', '-f', '-d');
    const others = [
      ['a web/ commit with no run trailer', unsigned],
      ['a signed commit that changes a file outside web/', beyondWeb],
      ['a signed commit whose web/ is not the target\'s (a rollback\'s)', otherWeb],
      ['a signed web/ commit made on a commit of the user\'s, not on the one the run recorded', afterUsers],
      ['a commit of the user\'s on top of the web/ commit', onTop],
    ];
    const wrong = others.map(([what, at], i) => [what, retryFrom(3 + i, at)]).filter(([, linked]) => linked !== '');
    if (wrong.length === 0) pass('any other commit is not taken for the update\'s web/ commit: no trailer, a change outside web/, another web/, another parent, or a commit on top');
    else fail(`linked when it should not be: ${JSON.stringify(wrong)}`);

    // A run whose core update had nothing to commit (the target changed only
    // web/) records no commit at all: it left HEAD on the commit its backup
    // holds and made its web/ commit right there. Killed before recording it,
    // its backup is still the one a retry from that commit continues.
    const webOnly = backup(8, usersFirst);
    const webOnlyCommit = on(usersFirst, g('rev-parse', `${afterUsers}^{tree}`), signed('chore: auto-update system files to v2: web/ 1 -> 2'));
    const unsignedThere = on(usersFirst, g('rev-parse', `${afterUsers}^{tree}`), 'web/ brought to the release by hand');
    const linkedWebOnly = retryFrom(9, webOnlyCommit);
    const linkedUnsigned = retryFrom(9, unsignedThere);
    const linkedAbove = retryFrom(9, on(webOnlyCommit, g('rev-parse', `${webOnlyCommit}^{tree}`), 'a commit of the user\'s on top'));
    if (linkedWebOnly === webOnly && linkedUnsigned === '' && linkedAbove === '') {
      pass('a run that committed nothing for the core and died before recording its web/ commit: the retry from that commit is linked to its backup, and no other commit there is');
    } else fail(`web-only run: retry linked to ${linkedWebOnly || 'nothing'}, an unsigned commit to ${linkedUnsigned || 'nothing'}, a commit on top to ${linkedAbove || 'nothing'}`);
    drop(webOnly);

    // The link that could not be written. The run is still known to continue
    // the first one, and says so in the error, so the caller can stop instead
    // of finishing as an update of its own. A link that is already there (a
    // re-exec's parent wrote it) is not an error.
    const noLinkWrites = { ...ctx, git: (...args) => {
      if (args[0] === 'update-ref' && String(args[1]).startsWith('refs/backup-pre-update-continues/')) throw new Error('cannot lock ref\nfatal: details');
      return g(...args);
    } };
    const unwritten = backup(9, web);
    let thrown = null;
    try { linkRetryBackup(unwritten, target, noLinkWrites); } catch (err) { thrown = err; }
    const refusedOk = thrown?.continues === first && thrown.message === 'cannot lock ref' && linkOf(unwritten) === '';
    const written = linkRetryBackup(unwritten, target, ctx);
    let again = '';
    try { again = linkRetryBackup(unwritten, target, noLinkWrites); } catch (err) { again = `threw ${err.message}`; }
    if (refusedOk && written === first && again === first) {
      pass('a link that cannot be written: the error names the backup this run continues; one already written is left as it is');
    } else fail(`unwritten link: ${JSON.stringify({ continues: thrown?.continues, message: thrown?.message, written, again })}`);
    g('update-ref', '-d', linkOf(unwritten));
    drop(unwritten);

    // A core commit that was never recorded (the run was killed right after
    // it, or the ref could not be written). It sits right on the commit the
    // backup holds and names the target in its trailer: a retry that starts on
    // it, or on the web/ commit made on it, continues that backup, also when a
    // commit-message hook rewrote the subject. Another target's update there
    // does not, even one of the same version, nor does a commit of the user's.
    g('update-ref', '-d', `refs/backup-pre-update-installed/${first}`);
    const coreTree = g('rev-parse', `${core}^{tree}`);
    const fromCore = retryFrom(8, core);
    const fromWeb = retryFrom(8, web);
    const fromRewritten = retryFrom(8, on(c0, coreTree, updateCommitMessage('2', [], target).replace(/^.*/, 'PROJ-7 system update')));
    const notTheUpdates = [
      ['a commit of the user\'s on the backed-up commit', on(c0, coreTree, 'my own change')],
      ['the updater\'s subject with no target named', on(c0, coreTree, 'chore: auto-update system files to v2')],
      ['an update to another target, of the same version', on(c0, coreTree, updateCommitMessage('2', [], c0))],
      ['a commit of the user\'s on top of the core commit', usersFirst],
      ['the core message on a commit of the user\'s, not on the backed-up commit', on(usersFirst, coreTree, updateCommitMessage('2', [], target))],
    ].map(([what, at]) => [what, retryFrom(8, at)]).filter(([, linked]) => linked !== '');
    if (fromCore === first && fromWeb === first && fromRewritten === first && notTheUpdates.length === 0) {
      pass('a core commit the first run never recorded: a retry from it (its subject rewritten or not), or from the web/ commit on it, is linked to that run\'s backup; another target\'s update or any other commit there is not');
    } else fail(`unrecorded core commit: from it ${fromCore || 'nothing'}, from the web/ commit ${fromWeb || 'nothing'}, rewritten ${fromRewritten || 'nothing'}, wrongly linked ${JSON.stringify(notTheUpdates)}`);

    // Git failing during the lookup is not the answer "continues nothing":
    // each read throws, without naming a backup.
    const reads = [
      ['listing the backups', (args) => args[0] === 'for-each-ref' && args.includes('refs/heads/backup-pre-update-*')],
      ['reading a paired target', (args) => args[0] === 'rev-parse' && String(args.at(-1)).startsWith('refs/backup-pre-update-target/')],
      ['reading the commit\'s message', (args) => args[0] === 'log'],
      ['reading the commit\'s parents', (args) => args[0] === 'rev-list'],
      ['reading an earlier link', (args) => args[0] === 'for-each-ref' && String(args.at(-1)).startsWith('refs/backup-pre-update-continues/')],
    ];
    const lookup = backup(8, web);
    const silent = reads.filter(([, matches]) => {
      const failing = { ...ctx, git: (...args) => {
        if (matches(args)) throw Object.assign(new Error('fatal: unable to read'), { status: 128 });
        return g(...args);
      } };
      try {
        linkRetryBackup(lookup, target, failing);
        return true;
      } catch (err) {
        return err.message !== 'fatal: unable to read' || err.continues !== undefined;
      }
    }).map(([what]) => what);
    if (silent.length === 0 && linkOf(lookup) === '') pass('a lookup git could not finish throws instead of finding nothing to continue');
    else fail(`lookup failures read as an answer: ${JSON.stringify(silent)}, linked ${linkOf(lookup) || 'nothing'}`);
    drop(lookup);

    // A ref that is there and cannot be read is not a missing one, though
    // rev-parse exits 1 for both: its object is gone, or its file is malformed.
    // The malformed cases need `show-ref --exists` (git 2.43); an older git
    // cannot tell them from a missing ref.
    const hasExists = (() => {
      try { g('show-ref', '--exists', 'refs/heads/none'); return true; } catch (err) { return err.status === 2; }
    })();
    const refFile = (ref) => join(dir, '.git', ref);
    const readAsAbsent = [];
    for (const ref of [`refs/heads/${first}`, targetRefForBackup(first), `refs/backup-pre-update-installed/${first}`]) {
      for (const [how, content] of [['object gone', '1'.repeat(40)], ['malformed', 'garbage'], ['empty', '']]) {
        if (how !== 'object gone' && !hasExists) continue;
        const retry = backup(8, web);
        const kept = existsSync(refFile(ref)) ? readFileSync(refFile(ref), 'utf8') : null;
        mkdirSync(join(refFile(ref), '..'), { recursive: true });
        writeFileSync(refFile(ref), content && `${content}\n`);
        let error = '';
        try { linkRetryBackup(retry, target, ctx); } catch (err) { error = err.message; }
        if (!error.startsWith(`git could not read the commit at ${ref};`)) readAsAbsent.push(`${ref} ${how}: ${error || 'no error'}`);
        if (kept === null) rmSync(refFile(ref), { force: true }); else writeFileSync(refFile(ref), kept);
        drop(retry);
      }
    }
    // The web/ commit's own tree gone: not "a commit without web/".
    {
      const retry = backup(8, web);
      const tree = g('rev-parse', `${web}^{tree}`);
      const object = join(dir, '.git', 'objects', tree.slice(0, 2), tree.slice(2));
      const loose = existsSync(object);
      if (loose) renameSync(object, `${object}.away`);
      let threw = !loose;
      try { linkRetryBackup(retry, target, ctx); } catch { threw = true; }
      if (loose) renameSync(`${object}.away`, object);
      if (!threw) readAsAbsent.push('the web/ commit\'s tree gone');
      drop(retry);
    }
    // git before 2.43 has no `show-ref --exists` (exit 129): a missing ref still
    // reads as missing, and one whose object is gone still throws.
    {
      const oldGit = { ...ctx, git: (...args) => {
        if (args[0] === 'show-ref' && args[1] === '--exists') throw Object.assign(new Error('unknown option `exists\''), { status: 129 });
        return g(...args);
      } };
      const retry = backup(8, web);
      if (linkRetryBackup(retry, target, oldGit) !== first) readAsAbsent.push('git without --exists: not linked');
      g('update-ref', '-d', linkOf(retry));
      const installedRef = `refs/backup-pre-update-installed/${first}`;
      mkdirSync(join(refFile(installedRef), '..'), { recursive: true });
      writeFileSync(refFile(installedRef), `${'1'.repeat(40)}\n`);
      let error = '';
      try { linkRetryBackup(retry, target, oldGit); } catch (err) { error = err.message; }
      if (!error.startsWith(`git could not read the commit at ${installedRef};`)) readAsAbsent.push(`git without --exists, object gone: ${error || 'no error'}`);
      rmSync(refFile(installedRef), { force: true });
      drop(retry);
    }
    if (readAsAbsent.length === 0 && retryFrom(8, web) === first) pass('an earlier backup whose refs are there but cannot be read (object gone, malformed, empty), or a commit whose tree is gone, throws instead of reading as absent');
    else fail(`unreadable refs read as absent: ${JSON.stringify(readAsAbsent)}`);

    // A run that did record its web/ commit is linked as before.
    g('update-ref', `refs/backup-pre-update-installed/${first}`, web);
    if (retryFrom(8, web) === first && retryFrom(9, core) === '') pass('a recorded web/ commit links as before, and only a retry that starts on it');
    else fail('a recorded web/ commit no longer links the retry that starts on it');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 1b. rollback --expect-backup ────────────────────────────────
{
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const moved = expectedBackupRefusal(b, 'backup-pre-update-1.2.3-20260901T120000Z', a) || '';
  if (expectedBackupRefusal(a, 'x', undefined) === null && expectedBackupRefusal(a, 'x', a.toUpperCase()) === null
    && /backup-pre-update-1\.2\.3-20260901T120000Z \(bbbbbbbbbbbb\), not the one expected \(aaaaaaaaaaaa\)/.test(moved)
    && /full commit SHA/.test(expectedBackupRefusal(a, 'x', 'abc123') || '') && /full commit SHA/.test(expectedBackupRefusal(a, 'x', null) || '')) {
    pass('--expect-backup: unset or the same commit passes, another commit or anything but a full SHA is refused');
  } else fail(`--expect-backup refusals: ${JSON.stringify({ moved })}`);
  const headMoved = expectedHeadRefusal(b, a) || '';
  if (expectedHeadRefusal(a, undefined) === null && expectedHeadRefusal(a, a.toUpperCase()) === null
    && /now on bbbbbbbbbbbb, not on the commit expected \(aaaaaaaaaaaa\)/.test(headMoved)
    && /full commit SHA/.test(expectedHeadRefusal(a, 'HEAD') || '') && /full commit SHA/.test(expectedHeadRefusal(a, null) || '')) {
    pass('--expect-head: unset or the same commit passes, another commit or anything but a full SHA is refused');
  } else fail(`--expect-head refusals: ${JSON.stringify({ headMoved })}`);
}

// ── 2. Through the CLI: killed while the dashboard starts, then run again ──
const fb = fixtureBase('co-web-retry-link-');
const { base, git, tail } = fb;
try {
  const fx = createUpstreamFixture(fb);
  const { inst, installedSha, installedWeb, releaseWeb, cli, head, webAt, diskIs, installService, serviceSupported, reset } = fx;
  if (!serviceSupported) {
    pass('killed while the dashboard starts: skipped, no dashboard service on this platform');
  } else {
    reset();
    installService(true);
    // The web/ commit is made, built and settled; the updater dies starting the
    // dashboard again, before apply records that commit against its backup.
    const first = cli(['apply', '--include-web', '--confirm'], { CO_TEST_SVC_START_KILL: '1' });
    const afterFirst = head();
    const rec = cli(['recover-web']);
    const second = cli(['apply', '--include-web', '--confirm']);
    const r = cli(['rollback', '--include-web', '--confirm']);
    const picked = (r.stdout.match(/Rolling back to: (\S+)/) || [])[1] || '';
    if (first.status !== 0 && webAt(afterFirst) === releaseWeb && git(inst, 'rev-parse', `${afterFirst}^:web`) === installedWeb
      && rec.status === 0 && second.status === 0 && /continues the update backed up in/.test(second.stdout)
      && r.status === 0 && picked && git(inst, 'rev-parse', `${picked}^{commit}`) === installedSha && webAt() === installedWeb && diskIs(installedWeb)) {
      pass('an update killed as it started the dashboard again, recovered and run again: the retry is linked, and rollback goes back to before the first run');
    } else {
      fail(`retry after a kill at the dashboard start: first ${first.status}, recover-web ${rec.status}, second ${second.status}, backup ${picked} ${tail(first)} ${tail(second)} ${tail(r)}`);
    }
  }

  // The same command run again, with the link to the first run's backup
  // impossible to write (a ref sits where the links' directory would be). The
  // retry stops before it changes anything and before its backup is paired,
  // so rollback still goes back to before the first run.
  {
    reset();
    const first = cli(['apply', '--include-web', '--confirm']);
    const afterFirst = head();
    git(inst, 'update-ref', 'refs/backup-pre-update-continues', 'HEAD');
    const second = cli(['apply', '--include-web', '--confirm']);
    // Read before the rollback below can put anything back: the refused run
    // left HEAD, the index and the tracked files as the first run did.
    const untouched = head() === afterFirst && git(inst, 'status', '--porcelain', '--untracked-files=no') === ''
      && webAt() === releaseWeb && diskIs(releaseWeb);
    const backups = git(inst, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/backup-pre-update-*').split('\n').filter(Boolean).sort();
    const pairedBackups = backups.filter((b) => { try { git(inst, 'show-ref', '--verify', '--quiet', `refs/backup-pre-update-target/${b}`); return true; } catch { return false; } });
    const r = cli(['rollback', '--include-web', '--confirm']);
    const picked = (r.stdout.match(/Rolling back to: (\S+)/) || [])[1] || '';
    if (first.status === 0 && second.status !== 0 && /continues the update backed up in \S+, but that could not be recorded/.test(second.stderr)
      && /No system files were changed/.test(second.stderr) && untouched && backups.length === 2 && pairedBackups.length === 1
      && pairedBackups[0] === backups[0] && r.status === 0 && picked === backups[0]
      && git(inst, 'rev-parse', `${picked}^{commit}`) === installedSha && webAt() === installedWeb && diskIs(installedWeb) && afterFirst !== installedSha) {
      pass('a retry whose link to the first backup cannot be written: it stops with nothing changed and its backup not paired, and rollback goes back to before the first run');
    } else {
      fail(`retry with an unwritable link: first ${first.status}, second ${second.status}, backups ${JSON.stringify(backups)}, paired ${JSON.stringify(pairedBackups)}, picked ${picked} ${tail(second)} ${tail(r)}`);
    }
    try { git(inst, 'update-ref', '-d', 'refs/backup-pre-update-continues'); } catch { /* the fixture is removed below */ }
  }

  // A retry refused after its backup was paired (here, by --expect-sha naming
  // another commit). The link is written before the pairing, so the refused
  // run's backup, taken after the first run, already leads back to the first
  // one: rollback does not stop at it. And rollback itself restores only the
  // backup the caller looked at (--expect-backup).
  {
    reset();
    const first = cli(['apply', '--include-web', '--confirm']);
    const afterFirst = head();
    const refused = cli(['apply', '--include-web', '--confirm', '--expect-sha', installedSha]);
    const untouched = head() === afterFirst && git(inst, 'status', '--porcelain', '--untracked-files=no') === '';
    const backups = git(inst, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/backup-pre-update-*').split('\n').filter(Boolean).sort();
    const paired = (b) => { try { git(inst, 'show-ref', '--verify', '--quiet', `refs/backup-pre-update-target/${b}`); return true; } catch { return false; } };
    const linked = backups.length === 2 ? git(inst, 'for-each-ref', '--format=%(refname)', `refs/backup-pre-update-continues/${backups[1]}/`) : '';
    const other = cli(['rollback', '--include-web', '--confirm', '--expect-backup', afterFirst]);
    // The right backup, compared with a commit the checkout is no longer on.
    const staleHead = cli(['rollback', '--expect-backup', installedSha, '--expect-head', installedSha]);
    // A pin given twice, or missing from the command that requires both. Each
    // would otherwise pass: the values that are read match.
    const pins = ['--expect-backup', installedSha, '--expect-head', afterFirst];
    const malformed = [
      [['rollback', ...pins, '--expect-head', installedSha], /supply --expect-head only once/],
      [['rollback', ...pins, `--expect-backup=${installedSha}`], /supply --expect-backup only once/],
      [['rollback-pinned', ...pins.slice(0, 2)], /rollback-pinned needs --expect-head/],
      [['rollback-pinned', ...pins.slice(2)], /rollback-pinned needs --expect-backup/],
    ].filter(([args, why]) => {
      const res = cli(args);
      return !(res.status === 1 && why.test(res.stderr) && /Nothing was changed/.test(res.stderr));
    }).map(([args]) => args.join(' '));
    // A stop that says which command to run next keeps the pins, so the retry
    // is not an unpinned one, and says what to do when one no longer matches.
    const retryHint = (res, command) => res.status === 1 && res.stderr.includes(`\`node update-system.mjs ${command}\``)
      && /compare the two again/.test(res.stderr) && !/update-system\.mjs rollback /.test(res.stderr);
    const pinnedWeb = `rollback-pinned --include-web --confirm ${pins.join(' ')}`;
    const journal = join(inst, '.git', 'career-ops', 'web-update', 'journal.json');
    const unhinted = retryHint(cli(['rollback-pinned', '--include-web', ...pins]), pinnedWeb) ? [] : ['no --confirm'];
    mkdirSync(join(journal, '..'), { recursive: true });
    writeFileSync(journal, '{}\n');
    if (!retryHint(cli(['rollback-pinned', '--include-web', '--confirm', ...pins]), pinnedWeb)) unhinted.push('pending journal');
    if (!retryHint(cli(['rollback-pinned', ...pins]), `rollback-pinned ${pins.join(' ')}`)) unhinted.push('pending journal, core only');
    const unpinned = cli(['rollback', '--include-web', '--confirm']);
    if (!unpinned.stderr.includes('then run `node update-system.mjs rollback --include-web --confirm` again.') || /compare the two again/.test(unpinned.stderr)) unhinted.push('pending journal, no pins');
    rmSync(journal, { force: true });
    if (unhinted.length === 0) pass('a pinned rollback that stops names the same pinned command to run again, and what to do when a pin no longer matches; one without pins reads as before');
    else fail(`rollback stops that name another command: ${JSON.stringify(unhinted)} ${tail(unpinned)}`);
    const stillThere = head() === afterFirst && webAt() === releaseWeb && diskIs(releaseWeb);
    const r = cli(['rollback-pinned', '--include-web', '--confirm', ...pins]);
    const picked = (r.stdout.match(/Rolling back to: (\S+)/) || [])[1] || '';
    if (first.status === 0 && refused.status !== 0 && /target moved since the preview/.test(refused.stderr) && untouched
      && backups.length === 2 && backups.every(paired) && linked === `refs/backup-pre-update-continues/${backups[1]}/${backups[0]}`
      && other.status === 1 && /Rollback refused: the backup it would restore is now \S+ .*not the one expected/.test(other.stderr) && /Nothing was changed/.test(other.stderr) && stillThere
      && staleHead.status === 1 && /Rollback refused: this checkout is now on \S+, not on the commit expected/.test(staleHead.stderr)
      && malformed.length === 0
      && r.status === 0 && picked === backups[0] && git(inst, 'rev-parse', `${picked}^{commit}`) === installedSha && webAt() === installedWeb && diskIs(installedWeb)) {
      pass('a retry refused after pairing is already linked, so rollback goes back to before the first run; rollback refuses another backup (--expect-backup) or another current commit (--expect-head), a repeated pin and a rollback-pinned without both, and restores when both match');
    } else {
      fail(`refused retry and --expect-backup: first ${first.status}, refused ${refused.status}, backups ${JSON.stringify(backups)}, linked ${linked}, other ${other.status}, stale head ${staleHead.status}, malformed pins accepted ${JSON.stringify(malformed)}, rollback ${r.status} ${picked} ${tail(refused)} ${tail(other)} ${tail(r)}`);
    }
  }
} catch (err) {
  fail(`web/ update e2e crashed: ${err.stack || err.message}`);
}

rmSync(base, { recursive: true, force: true, maxRetries: 3 });
