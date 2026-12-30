#!/usr/bin/env node
/**
 * updater-web-update-rerun-rollback.test.mjs — the opt-in web/ update through
 * the CLI (#3269), the cases a review of it added: the same `apply
 * --include-web --confirm` run again from the web/ commit is still linked to
 * the first run's backup, while a commit of the user's made meanwhile is never
 * taken for the update's; `rollback --include-web` does not report a restored
 * web/ as not restored when only the dashboard start failed; and the rollback
 * path guards are read again after the web/ step.
 *
 * Same fixture as updater-web-update-apply.test.mjs
 * (tests/helpers/web-update-fixture.mjs), in a file of its own so each stays
 * inside the per-file time budget.
 */
import { rmSync, existsSync, readdirSync, lstatSync } from 'fs';
import { join } from 'path';
import { pass, fail } from './helpers.mjs';
import { fixtureBase, createUpstreamFixture } from './helpers/web-update-fixture.mjs';

const fb = fixtureBase('co-web-rerun-');
const { base, git, read, tail } = fb;

console.log('\n🧪 web/ update: a repeated apply --include-web, rollback with a failed dashboard start, guards after the web/ step');

try {
  const fx = createUpstreamFixture(fb);
  const { inst, installedSha, installedWeb, cli, head, webAt, diskIs, installService, serviceSupported, reset } = fx;

  // The same command run again after it finished: HEAD is on the web/ commit,
  // not the core commit, and the second run is still linked to the first run's
  // backup, so rollback goes back to before the update.
  {
    reset();
    const first = cli(['apply', '--include-web', '--confirm']);
    const afterFirst = head();
    const second = cli(['apply', '--include-web', '--confirm']);
    const r = cli(['rollback', '--include-web', '--confirm']);
    const picked = (r.stdout.match(/Rolling back to: (\S+)/) || [])[1] || '';
    if (first.status === 0 && second.status === 0 && afterFirst !== installedSha && git(inst, 'rev-parse', `${afterFirst}^:web`) === installedWeb
      && /continues the update backed up in/.test(second.stdout) && r.status === 0
      && picked && git(inst, 'rev-parse', `${picked}^{commit}`) === installedSha && webAt() === installedWeb && diskIs(installedWeb)) {
      pass('apply --include-web run twice: the second run, starting on the web/ commit, is linked, and rollback --include-web goes back to before the first');
    } else fail(`repeat after a finished --include-web: first ${first.status}, second ${second.status}, backup ${picked} ${tail(second)} ${tail(r)}`);
  }

  // The same when the first run ended with exit 4 because the dashboard did
  // not start again: web/ was committed, and the retry is linked.
  if (serviceSupported) {
    reset();
    installService(true);
    const first = cli(['apply', '--include-web', '--confirm'], { CO_TEST_SVC_START_FAIL: '1' });
    const second = cli(['apply', '--include-web', '--confirm']);
    const r = cli(['rollback']);
    const picked = (r.stdout.match(/Rolling back to: (\S+)/) || [])[1] || '';
    if (first.status === 4 && second.status === 0 && /continues the update backed up in/.test(second.stdout)
      && r.status === 0 && picked && git(inst, 'rev-parse', `${picked}^{commit}`) === installedSha) {
      pass('a dashboard that did not start again (exit 4, web/ committed), then run again: the retry is linked to the first run\'s backup');
    } else fail(`retry after a failed dashboard start: first ${first.status}, second ${second.status}, backup ${picked} ${tail(first)} ${tail(second)}`);
  }

  // A commit of the user's made while the dashboard was stopping: the web/
  // transaction refuses the moved HEAD and makes no commit, and the user's
  // commit, though a child of the commit the step started from, is not
  // recorded as this update's. The retry is a rollback point of its own.
  if (serviceSupported) {
    reset();
    installService(true);
    const first = cli(['apply', '--include-web', '--confirm'], { CO_TEST_STOP_COMMIT: 'my-notes.md' });
    const mine = head();
    const second = cli(['apply', '--include-web', '--confirm']);
    const r = cli(['rollback']);
    const picked = (r.stdout.match(/Rolling back to: (\S+)/) || [])[1] || '';
    if (first.status === 4 && /HEAD moved during the web\/ update/.test(first.stderr) && git(inst, 'log', '-1', '--format=%s', mine) === 'my commit during the update'
      && second.status === 0 && !/continues the update backed up in/.test(second.stdout) && r.status === 0
      && picked && git(inst, 'rev-parse', `${picked}^{commit}`) === mine) {
      pass('a commit of the user\'s made during the web/ step is not recorded as the update\'s: the retry is not linked, and rollback restores its own backup');
    } else fail(`user commit during the web/ step: first ${first.status}, second ${second.status}, backup ${picked} ${tail(first)} ${tail(second)}`);
  }

  // rollback --include-web with the dashboard not starting again: web/ is
  // restored, so the closing line does not say it was not.
  if (serviceSupported) {
    reset();
    installService(true);
    const applied = cli(['apply', '--include-web', '--confirm']);
    const r = cli(['rollback', '--include-web', '--confirm'], { CO_TEST_SVC_START_FAIL: '1' });
    if (applied.status === 0 && r.status === 4 && webAt() === installedWeb && diskIs(installedWeb)
      && /The web\/ step is incomplete/.test(r.stderr) && !/web\/ was not restored/.test(r.stderr) && /recover-web/.test(r.stderr)) {
      pass('rollback --include-web, dashboard not started again: exit 4 with recover-web named, and web/ is not reported as not restored');
    } else fail(`rollback with a failed dashboard start ${tail(r)}`);
  }

  // A directory replaced by a symlink to one outside the checkout while
  // rollback --include-web rebuilt web/: the path guards are read again after
  // the web/ step, so nothing is saved, restored or removed through the link,
  // --force or not.
  if (process.platform !== 'win32') {
    reset();
    const applied = cli(['apply', '--include-web', '--confirm']);
    const outside = join(base, 'outside-modes');
    rmSync(outside, { recursive: true, force: true });
    const updated = read(join(inst, 'modes', 'update.md'));
    const r = cli(['rollback', '--include-web', '--confirm', '--force'], { CO_TEST_NPM_SYMLINK_DIR: 'modes', CO_TEST_NPM_SYMLINK_TO: outside });
    const rollbackDir = join(inst, '.git', 'career-ops', 'rollback');
    const savedThrough = existsSync(rollbackDir) ? readdirSync(rollbackDir).filter((d) => existsSync(join(rollbackDir, d, 'modes'))) : [];
    const onDiskIs = (file) => git(inst, 'hash-object', '--', file) === git(inst, 'rev-parse', `${installedSha}:${file}`);
    if (applied.status === 0 && r.status === 0 && webAt() === installedWeb && lstatSync(join(inst, 'modes')).isSymbolicLink()
      && /modes\/update\.md has symlinked parent modes; leaving it untouched/.test(r.stderr)
      && read(join(outside, 'update.md')) === updated && savedThrough.length === 0 && onDiskIs('VERSION')) {
      pass('rollback --include-web --force: a directory turned into a symlink during the web/ step is left alone, and nothing is read or written through it');
    } else fail(`symlinked directory during the web/ restore: saved ${JSON.stringify(savedThrough)}, outside copy unchanged ${read(join(outside, 'update.md')) === updated} ${tail(r)}`);
    rmSync(join(inst, 'modes'), { force: true });
    rmSync(outside, { recursive: true, force: true });
  }
} catch (err) {
  fail(`web/ update e2e crashed: ${err.stack || err.message}`);
}

rmSync(base, { recursive: true, force: true, maxRetries: 3 });
