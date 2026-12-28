// tests/backup.test.mjs — backup.mjs: destination discovery, exclusions, copy.
import { pass, fail, NODE, ROOT } from './helpers.mjs';
import { spawnSync } from 'child_process';
import { join, resolve } from 'path';
import { pathToFileURL } from 'url';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync, rmSync, realpathSync, utimesSync, symlinkSync, chmodSync, statSync } from 'fs';
import { tmpdir } from 'os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

console.log('\nbackup.mjs — back up the User Layer to a drive or folder');
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'co-backup-')));
// An ambient override would change which template variants count as yours.
const ambientProfile = process.env.CAREER_OPS_PROFILE;
delete process.env.CAREER_OPS_PROFILE;
try {
  const b = await import(pathToFileURL(join(ROOT, 'backup.mjs')).href);
  const put = (base, rel, text = 'x') => {
    mkdirSync(join(base, rel, '..'), { recursive: true });
    writeFileSync(join(base, rel), text);
  };

  // Exclusions: secrets, third-party PII, caches, lock/temp files.
  for (const rel of ['.env', 'data/.env', 'data/cache/http/a', '.DS_Store', 'data/x.lock', 'data/y.part']) {
    assert.equal(b.isExcluded(rel), true, rel);
  }
  for (const rel of ['cv.md', 'data/applications.md', 'data/cacheable.md', 'reports/001-a.md']) {
    assert.equal(b.isExcluded(rel), false, rel);
  }
  // The LinkedIn export holds other people's contact details: opt-in only.
  assert.equal(b.isExcluded('data/Connections.csv'), true);
  assert.equal(b.isExcluded('data/connections.csv'), true);
  assert.equal(b.isExcluded('Data/CONNECTIONS.CSV'), true);
  assert.equal(b.isExcluded('data/contacts.tsv'), true);
  assert.equal(b.isExcluded('data/reply-candidates.json'), true);
  assert.equal(b.isExcluded('output/contacts.vcf'), true);
  assert.equal(b.isExcluded('output/Contacts.VCF'), true);
  assert.equal(b.isExcluded('output/contacts.vcf', { includeContacts: true }), false);
  assert.equal(b.isExcluded('output/caller-id.vcf'), true);
  // Copies of a contact file go with it (and are included with it); unrelated copies are not held back.
  for (const f of ['data/contacts.tsv.bak', 'data/Connections.csv.orig', 'output/contacts.vcf.bak', 'data/.contacts.tsv.bak', 'data/.Connections.csv', 'output/.contacts.vcf', 'output/.vcf']) {
    assert.equal(b.isExcluded(f), true, f);
    assert.equal(b.isExcluded(f, { includeContacts: true }), false, `${f} with --include-contacts`);
  }
  // Editor swap/autosave files are never copied, even with --include-contacts.
  for (const f of ['data/.contacts.tsv.swp', 'data/.reply-candidates.json.swo', 'data/#contacts.tsv#', 'data/.contacts.tsv.swn', 'data/.#contacts.tsv', 'data/contacts.tsv.swm']) {
    assert.equal(b.isExcluded(f), true, f);
    assert.equal(b.isExcluded(f, { includeContacts: true }), true, `${f} with --include-contacts`);
  }
  assert.equal(b.isExcluded('data/applications.md.bak'), false);
  // Editor temp files are never copied, for any file; secrets keep their editor copies out too.
  for (const f of ['data/.applications.md.swp', 'data/#applications.md#', 'data/.#applications.md', 'data/..env.swp', 'data/#.env#', 'data/.env.bak', 'data/.env~', 'cv.md~']) {
    assert.equal(b.isExcluded(f), true, f);
    assert.equal(b.isExcluded(f, { includeContacts: true }), true, `${f} with --include-contacts`);
  }
  assert.equal(b.isExcluded('data/applications.md'), false);
  assert.equal(b.isExcluded('~'), false);
  assert.equal(b.isExcluded('output/sub/Phone.VCF'), true);
  assert.equal(b.isExcluded('output/caller-id.vcf', { includeContacts: true }), false);
  assert.equal(b.isExcluded('output/cv.pdf'), false);
  assert.equal(b.isExcluded('data/contacts.tsv', { includeContacts: true }), false);
  assert.equal(b.isExcluded('config/.ENV'), true);
  assert.equal(b.isExcluded('plugins.local/x/.git/config'), true);
  assert.equal(b.isExcluded('plugins.local/x/node_modules/a.js'), true);
  assert.equal(b.isExcluded('plugins.local/x/index.mjs'), false);
  assert.equal(b.isExcluded('data/Connections.csv', { includeContacts: true }), false);
  pass('excludes secrets, caches, lock/temp files and the LinkedIn export unless asked');

  // The file list is the updater's USER_PATHS, not a second copy.
  const listed = b.backupPaths(tmp);
  for (const p of ['cv.md', 'data', 'reports', '.career-ops-web', 'config/profile.yml', 'config/privacy.yml', 'config/local-paths.txt']) {
    assert.ok(listed.includes(p), `backs up ${p}`);
  }
  assert.ok(!listed.some((p) => p.endsWith('/')), 'no trailing slashes');
  pass('file list comes from USER_PATHS');

  // Destination discovery, on a fake home.
  const home = join(tmp, 'home');
  const cloud = join(home, 'Library', 'CloudStorage');
  const opts = { home, platform: 'darwin', env: {}, provider: 'google-drive' };
  assert.throws(() => b.resolveDestination({ home, platform: 'darwin', env: {} }), /No backup destination chosen/);
  assert.throws(() => b.resolveDestination({ home, platform: 'darwin', env: {}, account: 'me@' }), /No backup destination chosen/);
  assert.throws(() => b.resolveDestination(opts), /No google-drive folder found/);

  mkdirSync(join(cloud, 'GoogleDrive-me@example.com', 'My Drive'), { recursive: true });
  const one = b.resolveDestination(opts);
  assert.equal(one.dest, join(cloud, 'GoogleDrive-me@example.com', 'My Drive', 'Backups', 'career-ops'));
  assert.equal(b.resolveDestination({ ...opts, folder: 'Work/co' }).dest.endsWith(join('My Drive', 'Work', 'co')), true);
  assert.throws(() => b.resolveDestination({ ...opts, folder: '../x' }), /relative path/);

  mkdirSync(join(cloud, 'GoogleDrive-work@example.com', 'My Drive'), { recursive: true });
  assert.throws(() => b.resolveDestination(opts), /will not guess/);
  assert.match(b.resolveDestination({ ...opts, account: 'work@' }).dest, /work@example\.com/);
  assert.throws(() => b.resolveDestination({ ...opts, account: 'nobody' }), /matches --account/);
  assert.throws(() => b.resolveDestination({ ...opts, provider: 'box' }), /Unknown provider/);
  pass('no default drive, --provider google-drive, --account for several drives, no guessing');

  mkdirSync(join(home, 'Dropbox'), { recursive: true });
  assert.equal(b.resolveDestination({ ...opts, provider: 'dropbox' }).dest, join(home, 'Dropbox', 'Backups', 'career-ops'));
  const flag = b.resolveDestination({ ...opts, dest: join(tmp, 'flag'), env: { CAREER_OPS_BACKUP_DIR: join(tmp, 'env') } });
  assert.equal(flag.dest, join(tmp, 'flag'));
  assert.equal(b.resolveDestination({ ...opts, env: { CAREER_OPS_BACKUP_DIR: join(tmp, 'env') } }).dest, join(tmp, 'env'));
  pass('--dest beats CAREER_OPS_BACKUP_DIR beats drive discovery; other providers work');

  // Refuses a destination inside the data it backs up.
  const root = join(tmp, 'root');
  mkdirSync(root, { recursive: true });
  assert.throws(() => b.assertSafeDestination(join(root, 'out', 'bk'), root, join(tmp, 'code')), /inside/);
  assert.throws(() => b.assertSafeDestination(root, root, join(tmp, 'code')), /inside/);
  b.assertSafeDestination(join(tmp, 'elsewhere'), root, join(tmp, 'code'));
  assert.throws(() => b.assertSafeDestination(tmp, root, join(tmp, 'code')), /contains/);
  // A case-different spelling of the data root is the same folder on a case-insensitive volume.
  if (existsSync(root.toUpperCase()) && root.toUpperCase() !== root) {
    assert.throws(() => b.assertSafeDestination(join(root.toUpperCase(), 'out', 'bk'), root, join(tmp, 'code')), /inside/);
  }
  pass('refuses a destination inside the data root');

  // Copy: whole files, exclusions honoured, unchanged skipped, nothing deleted.
  put(root, 'cv.md', 'cv');
  const sourceCv = join(root, 'cv.md');
  const destCv = join(tmp, 'backup', 'career-ops', 'cv.md');
  const originalMtime = new Date('2026-01-01T00:00:00.000Z');
  utimesSync(sourceCv, originalMtime, originalMtime);
  put(root, 'data/applications.md', 'tracker');
  put(root, 'data/.env', 'SECRET=1');
  put(root, 'data/Connections.csv', 'connections');
  put(root, 'data/contacts.tsv', 'contacts');
  put(root, 'data/reply-candidates.json', '[]');
  put(root, '.career-ops-web/chats.json', '{}');
  put(root, 'data/cache/http/h', 'cache');
  put(root, 'reports/001-a-2026-01-01.md', 'report');
  put(root, 'node_modules/x/index.js', 'not user data');
  put(root, '.claude/settings.json', '{"env":{"TOKEN":"x"}}');
  put(root, 'opencode.json', '{}');
  put(root, 'modes/_shared.md', 'system file');
  const dest = join(tmp, 'backup', 'career-ops');
  mkdirSync(join(tmp, 'backup'));

  // The exported API refuses contact files bound for a synced folder too, not only the CLI.
  const apiHome = join(tmp, 'api-home');
  mkdirSync(join(apiHome, 'Dropbox'), { recursive: true });
  const savedHome = process.env.HOME;
  const savedProfile = process.env.USERPROFILE;
  process.env.HOME = apiHome;
  process.env.USERPROFILE = apiHome;
  try {
    const syncedDest = join(apiHome, 'Dropbox', 'Backups', 'career-ops');
    assert.throws(() => b.runBackup({ dataRoot: root, dest: syncedDest, includeContacts: true }), /inside dropbox/);
    assert.equal(existsSync(syncedDest), false);
    assert.doesNotThrow(() => b.runBackup({ dataRoot: root, dest: syncedDest, dryRun: true }));
  } finally {
    // Assigning undefined would store the string "undefined", so delete when unset.
    for (const [key, value] of [['HOME', savedHome], ['USERPROFILE', savedProfile]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const dry = b.runBackup({ dataRoot: root, dest, dryRun: true });
  assert.equal(dry.copied, 6);
  assert.equal(dry.found, 6);
  assert.equal(existsSync(dest), false);

  const first = b.runBackup({ dataRoot: root, dest });
  assert.equal(first.copied, 6);
  assert.equal(first.found, 6);
  assert.deepEqual(first.failed, []);
  assert.equal(readFileSync(join(dest, 'data/applications.md'), 'utf8'), 'tracker');
  for (const rel of ['data/.env', 'data/cache/http/h', 'node_modules/x/index.js', 'modes/_shared.md']) {
    assert.equal(existsSync(join(dest, rel)), false, rel);
  }
  assert.equal(existsSync(join(dest, 'data/Connections.csv')), false, 'LinkedIn export is opt-in');
  assert.equal(existsSync(join(dest, 'data/contacts.tsv')), false, 'contacts are opt-in');
  assert.equal(existsSync(join(dest, 'data/reply-candidates.json')), false, 'reply candidates are opt-in');
  assert.equal(readFileSync(join(dest, '.career-ops-web/chats.json'), 'utf8'), '{}');
  assert.equal(JSON.parse(readFileSync(join(dest, b.MANIFEST_NAME), 'utf8')).copied, 6);

  const second = b.runBackup({ dataRoot: root, dest });
  assert.equal(second.copied, 0);
  assert.equal(second.unchanged, 6);

  // Same-size edits within the timestamp tolerance must still be backed up.
  const closeMtime = new Date(originalMtime.getTime() + 500);
  put(root, 'cv.md', 'CV');
  utimesSync(sourceCv, closeMtime, closeMtime);
  assert.equal(b.runBackup({ dataRoot: root, dest }).copied, 1);
  assert.equal(readFileSync(destCv, 'utf8'), 'CV');

  put(root, 'cv.md', 'cv, edited');
  utimesSync(join(root, 'cv.md'), new Date(), new Date(Date.now() + 60_000));
  assert.equal(b.runBackup({ dataRoot: root, dest }).copied, 1);
  assert.equal(readFileSync(join(dest, 'cv.md'), 'utf8'), 'cv, edited');

  rmSync(join(root, 'reports/001-a-2026-01-01.md'));
  b.runBackup({ dataRoot: root, dest });
  assert.equal(existsSync(join(dest, 'reports/001-a-2026-01-01.md')), true);
  pass('copies only user files, skips unchanged, re-copies edits, never deletes');

  assert.equal(existsSync(join(dest, '.claude/settings.json')), true, 'USER_PATHS files are copied');
  assert.equal(existsSync(join(dest, 'opencode.json')), true);
  const withConnections = b.runBackup({ dataRoot: root, dest, includeContacts: true });
  assert.equal(withConnections.copied, 3);
  assert.equal(readFileSync(join(dest, 'data/contacts.tsv'), 'utf8'), 'contacts');
  assert.equal(readFileSync(join(dest, 'data/Connections.csv'), 'utf8'), 'connections');
  pass('--include-contacts copies the LinkedIn export, contacts and reply candidates');

  assert.throws(() => b.runBackup({ dataRoot: root, dest: join(root, 'out') }), /inside/);
  assert.throws(() => b.runBackup({ dataRoot: root, dest: tmp }), /contains/);
  pass('runBackup itself rejects a destination that overlaps the data root');

  // Nothing found: reported, not a silent success; no manifest written.
  const empty = join(tmp, 'empty-root');
  mkdirSync(empty);
  const none = b.runBackup({ dataRoot: empty, dest: join(tmp, 'backup', 'empty') });
  assert.equal(none.found, 0);
  assert.equal(existsSync(join(tmp, 'backup', 'empty', b.MANIFEST_NAME)), false);
  // A run of only unchanged files is not "nothing found".
  assert.equal(b.runBackup({ dataRoot: root, dest, includeContacts: true }).found, 8);
  pass('a run that finds nothing says so; unchanged files still count as found');

  // A symlinked parent can lead out of the data root: skipped.
  const linked = join(tmp, 'linked-root');
  const outside = join(tmp, 'outside');
  put(outside, 'profile.yml', 'private');
  put(linked, 'cv.md', 'cv');
  let canLink = true;
  try { symlinkSync(outside, join(linked, 'config')); } catch { canLink = false; }
  if (canLink) {
  const viaLink = b.runBackup({ dataRoot: linked, dest: join(tmp, 'backup', 'linked') });
  assert.equal(viaLink.copied, 1);
  assert.equal(existsSync(join(tmp, 'backup', 'linked', 'config', 'profile.yml')), false);
  pass('skips a symlinked parent folder');
  } else {
    pass('skips a symlinked parent folder (skipped: cannot create symlinks here)');
  }

  // A symlinked folder inside the destination must not be written through.
  if (canLink) {
    const srcRoot = join(tmp, 'sym-src');
    put(srcRoot, 'cv.md', 'cv');
    put(srcRoot, 'config/profile.yml', 'mine');
    const symDest = join(tmp, 'backup', 'sym-dest');
    const live = join(tmp, 'sym-live');
    put(live, 'profile.yml', 'LIVE');
    mkdirSync(symDest, { recursive: true });
    symlinkSync(live, join(symDest, 'config'));
    const through = b.runBackup({ dataRoot: srcRoot, dest: symDest });
    assert.equal(readFileSync(join(live, 'profile.yml'), 'utf8'), 'LIVE');
    assert.equal(through.failed.length, 1);
    pass('does not write through a symlinked folder in the destination');
  }

  // One unreadable file is a failure entry; the rest of the run carries on.
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const bad = join(tmp, 'bad-root');
    put(bad, 'cv.md', 'cv');
    put(bad, 'data/locked.md', 'locked');
    put(bad, 'data/ok.md', 'ok');
    chmodSync(join(bad, 'data/locked.md'), 0o000);
    const partial = b.runBackup({ dataRoot: bad, dest: join(tmp, 'backup', 'bad') });
    chmodSync(join(bad, 'data/locked.md'), 0o600);
    assert.equal(partial.failed.length, 1);
    assert.equal(partial.failed[0].path, join('data', 'locked.md'));
    assert.equal(partial.copied, 2);

    // One unreadable folder is a failure entry too; the other files still back up.
    const lockedDir = join(tmp, 'locked-dir-root');
    put(lockedDir, 'cv.md', 'cv');
    put(lockedDir, 'output/ok.md', 'ok');
    put(lockedDir, 'output/private/secret.md', 'x');
    chmodSync(join(lockedDir, 'output/private'), 0o000);
    let dirRun;
    try {
      dirRun = b.runBackup({ dataRoot: lockedDir, dest: join(tmp, 'backup', 'locked-dir') });
    } finally {
      chmodSync(join(lockedDir, 'output/private'), 0o700);
    }
    assert.equal(dirRun.failed.length, 1);
    assert.equal(dirRun.failed[0].path, join('output', 'private'));
    assert.equal(existsSync(join(tmp, 'backup', 'locked-dir', 'output', 'ok.md')), true);

    // An entry under an unreadable parent folder is reported, not dropped.
    const lockedParent = join(tmp, 'locked-parent-root');
    put(lockedParent, 'cv.md', 'cv');
    put(lockedParent, 'config/profile.yml', 'x: 1\n');
    chmodSync(join(lockedParent, 'config'), 0o000);
    let parentRun;
    try {
      parentRun = b.runBackup({ dataRoot: lockedParent, dest: join(tmp, 'backup', 'locked-parent') });
    } finally {
      chmodSync(join(lockedParent, 'config'), 0o700);
    }
    assert.equal(parentRun.failed.some((f) => f.path.startsWith('config')), true);

    // An unreadable templates/ folder is a failure, not a silent omission.
    const lockedTpl = join(tmp, 'locked-tpl-root');
    put(lockedTpl, 'cv.md', 'cv');
    put(lockedTpl, 'templates/cv-jane-acme.html', 'generated');
    chmodSync(join(lockedTpl, 'templates'), 0o000);
    let tplFail;
    try {
      tplFail = b.runBackup({ dataRoot: lockedTpl, dest: join(tmp, 'backup', 'locked-tpl') });
    } finally {
      chmodSync(join(lockedTpl, 'templates'), 0o700);
    }
    assert.equal(tplFail.failed.some((f) => f.path === 'templates'), true);
    assert.equal(existsSync(join(tmp, 'backup', 'bad', 'data', 'ok.md')), true);
    pass('an I/O error on one file does not abort the run');
  }

  // plugins.lock is a User Layer file despite the .lock suffix.
  const lockRoot = join(tmp, 'lock-root');
  put(lockRoot, 'plugins.lock', '{}');
  put(lockRoot, 'other.lock', 'x');
  const lockRun = b.runBackup({ dataRoot: lockRoot, dest: join(tmp, 'backup', 'lock') });
  assert.equal(existsSync(join(tmp, 'backup', 'lock', 'plugins.lock')), true);
  assert.equal(existsSync(join(tmp, 'backup', 'lock', 'other.lock')), false);
  assert.equal(lockRun.failed.length, 0);

  // Agent-tool settings headed for a synced folder carry a warning.
  const warnHome = join(tmp, 'warn-home');
  mkdirSync(join(warnHome, 'Dropbox'), { recursive: true });
  const warnRoot = join(tmp, 'warn-root');
  put(warnRoot, 'cv.md', 'cv');
  put(warnRoot, '.claude/settings.json', '{}');
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  process.env.HOME = warnHome;
  process.env.USERPROFILE = warnHome;
  try {
    const syncedRun = b.runBackup({ dataRoot: warnRoot, dest: join(warnHome, 'Dropbox', 'Backups', 'career-ops') });
    // Agent-tool settings are kept out of a synced destination, and the run says so.
    assert.equal(syncedRun.warnings.some((w) => /agent-tool settings.*not copied.*dropbox/.test(w)), true);
    assert.equal(existsSync(join(warnHome, 'Dropbox', 'Backups', 'career-ops', '.claude', 'settings.json')), false);
    assert.equal(existsSync(join(warnHome, 'Dropbox', 'Backups', 'career-ops', 'cv.md')), true);
    // No warning when nothing was skipped: shipped .claude/skills/ is not a settings file.
    const skillsRoot = join(tmp, 'skills-root');
    put(skillsRoot, 'cv.md', 'cv');
    put(skillsRoot, '.claude/skills/career-ops/SKILL.md', 'shipped');
    const skillsRun = b.runBackup({ dataRoot: skillsRoot, dest: join(warnHome, 'Dropbox', 'Backups', 'skills') });
    assert.equal(skillsRun.warnings.some((w) => /agent-tool settings/.test(w)), false);
    // A declared settings file is counted and left out too.
    const declRoot = join(tmp, 'decl-agent-root');
    put(declRoot, 'cv.md', 'cv');
    put(declRoot, 'config/local-paths.txt', '.claude/settings.local.json\n');
    put(declRoot, '.claude/settings.local.json', '{}');
    const declRun = b.runBackup({ dataRoot: declRoot, dest: join(warnHome, 'Dropbox', 'Backups', 'decl') });
    assert.equal(declRun.warnings.some((w) => /1 agent-tool settings file\(s\).*not copied/.test(w)), true);
    assert.equal(existsSync(join(warnHome, 'Dropbox', 'Backups', 'decl', '.claude', 'settings.local.json')), false);
    const localRun = b.runBackup({ dataRoot: warnRoot, dest: join(tmp, 'backup', 'warn-local') });
    assert.equal(localRun.warnings.some((w) => /agent-tool settings/.test(w)), false);
    assert.equal(existsSync(join(tmp, 'backup', 'warn-local', '.claude', 'settings.json')), true);
  } finally {
    for (const [key, value] of [['HOME', prevHome], ['USERPROFILE', prevProfile]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  // A missing first component directly under a root must keep its full name.
  assert.equal(b.canonical(join(process.platform === 'win32' ? process.cwd().slice(0, 3) : '/', 'career-ops-no-such-dir', 'x')).endsWith(join('career-ops-no-such-dir', 'x')), true);

  // templates/ holds shipped files and yours: only generated CVs/covers and the
  // configured variant are backed up.
  const tplRoot = join(tmp, 'tpl-root');
  put(tplRoot, 'cv.md', 'cv');
  put(tplRoot, 'config/profile.yml', 'cv:\n  template: mine\n');
  put(tplRoot, 'templates/cv-jane-acme.html', 'generated');
  put(tplRoot, 'templates/cover-jane-acme.html', 'generated');
  put(tplRoot, 'templates/cv-template.html', 'shipped');
  put(tplRoot, 'templates/cv-template.mine.html', 'configured variant');
  put(tplRoot, 'templates/my-pack/cv-template.mine.html', 'packed variant');
  put(tplRoot, 'templates/cv-template.other.html', 'unconfigured variant');
  put(tplRoot, 'templates/cover-letter-template.html', 'shipped');
  const tplRun = b.runBackup({ dataRoot: tplRoot, dest: join(tmp, 'backup', 'tpl') });
  const has = (f) => existsSync(join(tmp, 'backup', 'tpl', 'templates', f));
  assert.deepEqual(
    ['cv-jane-acme.html', 'cover-jane-acme.html', 'cv-template.mine.html', 'my-pack/cv-template.mine.html'].map(has),
    [true, true, true, true],
  );
  assert.deepEqual(
    ['cv-template.html', 'cv-template.other.html', 'cover-letter-template.html'].map(has),
    [false, false, false],
  );
  assert.equal(tplRun.failed.length, 0);

  // A variant selected only by the CAREER_OPS_PROFILE override is yours too.
  const ovRoot = join(tmp, 'ov-root');
  put(ovRoot, 'cv.md', 'cv');
  put(ovRoot, 'config/profile.yml', 'cv:\n  template: standard\n');
  put(ovRoot, 'templates/cv-template.mine.html', 'selected by the override');
  put(ovRoot, 'templates/cv-template.other.html', 'unselected');
  const overrideProfile = join(tmp, 'override-profile.yml');
  writeFileSync(overrideProfile, 'cv:\n  template: mine\n');
  const savedOverride = process.env.CAREER_OPS_PROFILE;
  process.env.CAREER_OPS_PROFILE = overrideProfile;
  try {
    const ovRun = b.runBackup({ dataRoot: ovRoot, dest: join(tmp, 'backup', 'ov') });
    // The active profile lives outside the data root, so the run says it was not copied.
    assert.ok(ovRun.warnings.some((w) => w.includes('CAREER_OPS_PROFILE') && w.includes('not copied')));
  } finally {
    if (savedOverride === undefined) delete process.env.CAREER_OPS_PROFILE;
    else process.env.CAREER_OPS_PROFILE = savedOverride;
  }
  // An active profile inside the data root is backed up at its own relative path.
  const activeRoot = join(tmp, 'active-profile-root');
  const activeDest = join(tmp, 'backup', 'active-profile');
  const activeText = 'cv:\n  template: mine\n';
  put(activeRoot, 'cv.md', 'cv');
  put(activeRoot, 'config/alternate.yml', activeText);
  put(activeRoot, 'templates/cv-template.mine.html', 'active variant');
  process.env.CAREER_OPS_PROFILE = join(activeRoot, 'config', 'alternate.yml');
  try {
    const activeRun = b.runBackup({ dataRoot: activeRoot, dest: activeDest });
    assert.equal(readFileSync(join(activeDest, 'config', 'alternate.yml'), 'utf8'), activeText);
    assert.equal(readFileSync(join(activeDest, 'templates', 'cv-template.mine.html'), 'utf8'), 'active variant');
    assert.deepEqual(activeRun.failed, []);
    assert.ok(!activeRun.warnings.some((w) => w.includes('CAREER_OPS_PROFILE')));

    // Covered directories must not count the active profile twice, and a shared
    // name prefix alone must not hide a profile outside that directory.
    for (const profileRel of ['data/profile.yml', 'database/profile.yml']) {
      const countedRoot = join(tmp, `counted-${profileRel.split('/')[0]}`);
      const countedDest = join(tmp, 'backup', `counted-${profileRel.split('/')[0]}`);
      put(countedRoot, 'cv.md', 'cv');
      put(countedRoot, profileRel, activeText);
      process.env.CAREER_OPS_PROFILE = join(countedRoot, profileRel);
      const expectedBytes = Buffer.byteLength('cv') + Buffer.byteLength(activeText);
      for (const dryRun of [true, false]) {
        const countedRun = b.runBackup({ dataRoot: countedRoot, dest: countedDest, dryRun });
        assert.equal(countedRun.found, 2, `${profileRel}: found (dryRun=${dryRun})`);
        assert.equal(countedRun.copied, 2, `${profileRel}: copied (dryRun=${dryRun})`);
        assert.equal(countedRun.unchanged, 0, `${profileRel}: unchanged (dryRun=${dryRun})`);
        assert.equal(countedRun.bytes, expectedBytes, `${profileRel}: bytes (dryRun=${dryRun})`);
        assert.deepEqual(countedRun.failed, []);
        if (dryRun) assert.equal(existsSync(countedDest), false);
      }
      assert.equal(readFileSync(join(countedDest, profileRel), 'utf8'), activeText);
      const unchangedRun = b.runBackup({ dataRoot: countedRoot, dest: countedDest });
      assert.equal(unchangedRun.found, 2);
      assert.equal(unchangedRun.copied, 0);
      assert.equal(unchangedRun.unchanged, 2);
      assert.equal(unchangedRun.bytes, 0);
    }

    // A failed parent listing must not hide a separately declared readable child.
    const fallbackRoot = join(tmp, 'fallback-root');
    put(fallbackRoot, 'config/local-paths.txt', 'fork-notes/\nfork-notes/profile.yml\n');
    put(fallbackRoot, 'fork-notes/profile.yml', activeText);
    process.env.CAREER_OPS_PROFILE = join(fallbackRoot, 'fork-notes/profile.yml');
    const originalReaddir = fs.readdirSync;
    fs.readdirSync = (path, ...args) => {
      if (resolve(path) === resolve(fallbackRoot, 'fork-notes')) {
        throw Object.assign(new Error('synthetic directory listing denied'), { code: 'EACCES' });
      }
      return originalReaddir(path, ...args);
    };
    syncBuiltinESMExports();
    try {
      for (const dryRun of [true, false]) {
        const fallbackDest = join(tmp, 'backup', `fallback-${dryRun}`);
        const fallback = b.runBackup({ dataRoot: fallbackRoot, dest: fallbackDest, dryRun });
        assert.equal(fallback.found, 2);
        assert.equal(fallback.copied, 2);
        assert.ok(fallback.failed.some((f) => f.path === 'fork-notes' && /listing denied/.test(f.error)));
        if (!dryRun) assert.equal(readFileSync(join(fallbackDest, 'fork-notes/profile.yml'), 'utf8'), activeText);
      }
    } finally {
      fs.readdirSync = originalReaddir;
      syncBuiltinESMExports();
    }

    // A profile at the marker path remains restorable, including on repeat runs.
    const markerRoot = join(tmp, 'marker-profile-root');
    const markerDest = join(tmp, 'backup', 'marker-profile');
    put(markerRoot, b.MANIFEST_NAME, activeText);
    process.env.CAREER_OPS_PROFILE = join(markerRoot, b.MANIFEST_NAME);
    for (const dryRun of [true, false, false]) {
      const markerRun = b.runBackup({ dataRoot: markerRoot, dest: markerDest, dryRun });
      assert.equal(markerRun.found, 1);
      assert.deepEqual(markerRun.failed, []);
      assert.ok(markerRun.warnings.some((w) => /completion marker was not written/.test(w)));
      if (!dryRun) assert.equal(readFileSync(join(markerDest, b.MANIFEST_NAME), 'utf8'), activeText);
    }

    // A candidate that contributes no payload cannot reserve the memory namespace.
    const profileMemory = join(tmp, 'profile-memory');
    put(profileMemory, 'MEMORY.md', 'fresh memory');
    for (const profileRel of ['claude-memory/missing.yml', 'claude-memory/.env']) {
      const emptyRoot = join(tmp, `empty-memory-${profileRel.endsWith('.env')}`);
      put(emptyRoot, 'cv.md', 'cv');
      if (profileRel.endsWith('.env')) put(emptyRoot, profileRel, activeText);
      process.env.CAREER_OPS_PROFILE = join(emptyRoot, profileRel);
      for (const dryRun of [true, false]) {
        const emptyDest = join(tmp, 'backup', `empty-memory-${profileRel.endsWith('.env')}-${dryRun}`);
        const memoryRun = b.runBackup({ dataRoot: emptyRoot, dest: emptyDest, dryRun, includeClaudeMemory: true, memoryDir: profileMemory });
        assert.equal(memoryRun.claudeMemory, 1);
        assert.deepEqual(memoryRun.failed, []);
        if (!dryRun) assert.equal(readFileSync(join(emptyDest, 'claude-memory/MEMORY.md'), 'utf8'), 'fresh memory');
      }
    }

    // Selecting a normally excluded file must not bypass the exclusions.
    put(activeRoot, 'config/.env', activeText);
    process.env.CAREER_OPS_PROFILE = join(activeRoot, 'config', '.env');
    const excludedDest = join(tmp, 'backup', 'excluded-profile');
    const excludedRun = b.runBackup({ dataRoot: activeRoot, dest: excludedDest });
    assert.equal(existsSync(join(excludedDest, 'config', '.env')), false);
    assert.deepEqual(excludedRun.failed, []);

    // Explicit profile entries must not bypass excluded ancestor directories.
    for (const profileRel of ['.env.private/profile.yml', 'config/cache.tmp/profile.yml']) {
      put(activeRoot, profileRel, activeText);
      process.env.CAREER_OPS_PROFILE = join(activeRoot, profileRel);
      const ancestorDest = join(tmp, 'backup', `excluded-${profileRel.split('/')[0]}`);
      const ancestorRun = b.runBackup({ dataRoot: activeRoot, dest: ancestorDest });
      assert.equal(existsSync(join(ancestorDest, profileRel)), false);
      assert.deepEqual(ancestorRun.failed, []);
    }

    // A profile under a linked parent still follows the normal skip-and-warn policy.
    if (canLink) {
      symlinkSync(join(activeRoot, 'config'), join(activeRoot, 'linked-config'));
      process.env.CAREER_OPS_PROFILE = join(activeRoot, 'linked-config', 'alternate.yml');
      const linkedDest = join(tmp, 'backup', 'linked-profile');
      const linkedRun = b.runBackup({ dataRoot: activeRoot, dest: linkedDest });
      assert.equal(existsSync(join(linkedDest, 'linked-config', 'alternate.yml')), false);
      assert.ok(linkedRun.warnings.some((w) => w.includes('alternate.yml') && w.includes('symlink')));
      assert.deepEqual(linkedRun.failed, []);
    }
  } finally {
    if (savedOverride === undefined) delete process.env.CAREER_OPS_PROFILE;
    else process.env.CAREER_OPS_PROFILE = savedOverride;
  }
  pass('backs up the active in-root profile without bypassing exclusions or symlink policy');

  // Without an override, a profile elsewhere (the process-wide data root) is not consulted,
  // even when that profile selects the variant.
  const noOvRoot = join(tmp, 'no-ov-root');
  put(noOvRoot, 'cv.md', 'cv');
  put(noOvRoot, 'templates/cv-template.mine.html', 'not selected here');
  const globalRoot = join(tmp, 'global-root');
  put(globalRoot, 'config/profile.yml', 'cv:\n  template: mine\n');
  const savedEnv = { profile: process.env.CAREER_OPS_PROFILE, root: process.env.CAREER_OPS_ROOT };
  delete process.env.CAREER_OPS_PROFILE;
  process.env.CAREER_OPS_ROOT = globalRoot;
  try {
    b.runBackup({ dataRoot: noOvRoot, dest: join(tmp, 'backup', 'no-ov') });
  } finally {
    for (const [key, value] of [['CAREER_OPS_PROFILE', savedEnv.profile], ['CAREER_OPS_ROOT', savedEnv.root]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.equal(existsSync(join(tmp, 'backup', 'no-ov', 'templates', 'cv-template.mine.html')), false);
  const ovHas = (f) => existsSync(join(tmp, 'backup', 'ov', 'templates', f));
  assert.deepEqual(['cv-template.mine.html', 'cv-template.other.html'].map(ovHas), [true, false]);

  // An inline-mapping profile selects a variant too (same reader as the resolver).
  const inlRoot = join(tmp, 'inl-root');
  put(inlRoot, 'cv.md', 'cv');
  put(inlRoot, 'config/profile.yml', 'cv: { template: mine }\n');
  put(inlRoot, 'templates/cv-template.mine.html', 'inline selected');
  const inlRun = b.runBackup({ dataRoot: inlRoot, dest: join(tmp, 'backup', 'inl') });
  assert.equal(existsSync(join(tmp, 'backup', 'inl', 'templates', 'cv-template.mine.html')), true);
  assert.equal(inlRun.failed.length, 0);

  // A profile that cannot be parsed is a reported failure, not a warning.
  const badProf = join(tmp, 'badprof-root');
  put(badProf, 'cv.md', 'cv');
  put(badProf, 'config/profile.yml', 'cv: [unclosed\n');
  const badRun = b.runBackup({ dataRoot: badProf, dest: join(tmp, 'backup', 'badprof') });
  assert.equal(badRun.failed.some((f) => f.path.endsWith('profile.yml')), true);

  // A destination that holds the checkout is refused when the data root is elsewhere.
  assert.throws(() => b.assertSafeDestination(join(tmp, 'co-parent'), join(tmp, 'dr'), join(tmp, 'co-parent', 'checkout')), /contains/);

  // A declaration file that cannot be parsed is reported as a failure; the built-in list is still backed up.
  const decl = join(tmp, 'decl-root');
  put(decl, 'cv.md', 'cv');
  put(decl, 'config/local-paths.txt', '/etc/passwd\n');
  const warned = b.runBackup({ dataRoot: decl, dest: join(tmp, 'backup', 'decl') });
  assert.equal(warned.failed.filter((f) => f.path === 'config/local-paths.txt').length, 1);
  assert.equal(warned.copied, 2);
  pass('an unparseable local-paths.txt is a failure and still backs up the built-in paths');

  // CLI: JSON result and exit codes, against the fixture root.
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_BACKUP_DIR: '' };
  const cli = (...args) => spawnSync(NODE, ['backup.mjs', ...args], { cwd: ROOT, env, encoding: 'utf8' });
  const ok = cli('--dest', join(tmp, 'backup', 'cli'), '--json');
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).ok, true);
  const noParent = cli('--dest', join(tmp, 'missing-drive', 'career-ops'), '--json');
  assert.equal(noParent.status, 2);
  assert.equal(existsSync(join(tmp, 'missing-drive')), false);
  assert.equal(cli('--dest', join(root, 'bk'), '--quiet').status, 2);
  assert.equal(cli('--dryrun').status, 2);
  assert.equal(cli('--dest').status, 2);
  // Nothing chosen: no default drive.
  const noDest = cli('--json');
  assert.equal(noDest.status, 2);
  assert.match(JSON.parse(noDest.stdout).error, /No backup destination chosen/);
  // A destination that cannot be created is a JSON error, not a stack trace.
  put(tmp, 'a-file', 'x');
  const blocked = cli('--dest', join(tmp, 'a-file', 'sub'), '--json');
  assert.equal(blocked.status, 2);
  assert.equal(JSON.parse(blocked.stdout).ok, false);
  // An empty data root is exit 1 with a message.
  const emptyRun = spawnSync(NODE, ['backup.mjs', '--dest', join(tmp, 'backup', 'e2')], {
    cwd: ROOT, env: { ...env, CAREER_OPS_ROOT: empty }, encoding: 'utf8',
  });
  assert.equal(emptyRun.status, 1);
  assert.match(emptyRun.stderr, /found nothing to back up/);
  const combo = cli('--provider', 'google-drive', '--include-contacts', '--json');
  assert.equal(combo.status, 2);
  assert.match(JSON.parse(combo.stdout).error, /cannot be combined/);
  // --dest inside a sync folder is refused with --include-contacts too.
  const fakeHome = join(tmp, 'home');
  mkdirSync(join(fakeHome, 'Dropbox', 'Backups'), { recursive: true });
  const homeEnv = { ...env, HOME: fakeHome, USERPROFILE: fakeHome };
  const syncedDest = join(fakeHome, 'Dropbox', 'Backups', 'career-ops');
  const synced = spawnSync(NODE, ['backup.mjs', '--dest', syncedDest, '--include-contacts', '--json'], { cwd: ROOT, env: homeEnv, encoding: 'utf8' });
  assert.equal(synced.status, 2);
  assert.match(JSON.parse(synced.stdout).error, /inside dropbox/);
  assert.equal(existsSync(syncedDest), false);
  const mixedCase = spawnSync(NODE, ['backup.mjs', '--dest', join(fakeHome, 'dropbox', 'Backups', 'career-ops'), '--include-contacts', '--json'], { cwd: ROOT, env: homeEnv, encoding: 'utf8' });
  assert.equal(mixedCase.status, 2);
  assert.match(JSON.parse(mixedCase.stdout).error, /inside dropbox/);
  // Without the flag the same destination is fine, and a non-synced one is fine with it.
  const syncedOk = spawnSync(NODE, ['backup.mjs', '--dest', syncedDest, '--json'], { cwd: ROOT, env: homeEnv, encoding: 'utf8' });
  assert.equal(syncedOk.status, 0);
  const localOk = spawnSync(NODE, ['backup.mjs', '--dest', join(tmp, 'backup', 'local-contacts'), '--include-contacts', '--json'], { cwd: ROOT, env: homeEnv, encoding: 'utf8' });
  assert.equal(localOk.status, 0);
  // A fresh drive with no Backups/ folder yet works with --provider.
  const freshHome = join(tmp, 'fresh-home');
  mkdirSync(join(freshHome, 'Dropbox'), { recursive: true });
  const fresh = spawnSync(NODE, ['backup.mjs', '--provider', 'dropbox', '--json'], { cwd: ROOT, env: { ...env, HOME: freshHome, USERPROFILE: freshHome }, encoding: 'utf8' });
  assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
  assert.equal(existsSync(join(freshHome, 'Dropbox', 'Backups', 'career-ops', 'cv.md')), true);
  pass('CLI exits 0 on success, 1 for a failed or empty run, 2 for a bad destination or option');

  // --include-claude-memory: Claude Code's auto-memory lives outside the data root.
  // The slug is the resolved checkout path (a drive letter on Windows) with every non-alphanumeric character as "-".
  const slugOf = (p) => resolve(p).replace(/[^a-zA-Z0-9]/g, '-');
  const slugRoot = join(tmp, 'slug', 'career_ops.v2');
  mkdirSync(slugRoot, { recursive: true });
  assert.match(slugOf(slugRoot), /career-ops-v2$/);
  assert.equal(/^[a-zA-Z0-9-]+$/.test(slugOf(slugRoot)), true);
  assert.equal(
    b.claudeMemoryDir({ codeRoot: slugRoot, home: join(tmp, 'h'), env: {} }),
    join(tmp, 'h', '.claude', 'projects', slugOf(slugRoot), 'memory'),
  );
  assert.equal(
    b.claudeMemoryDir({ codeRoot: slugRoot, home: join(tmp, 'h'), env: { CLAUDE_CONFIG_DIR: join(tmp, 'cfg') } }),
    join(tmp, 'cfg', 'projects', slugOf(slugRoot), 'memory'),
  );
  // A linked git worktree shares the main checkout's memory folder.
  const mainRepo = join(tmp, 'wt', 'main');
  const linkedTree = join(tmp, 'wt', 'linked');
  put(mainRepo, '.git/worktrees/linked/commondir', '../..\n');
  put(linkedTree, '.git', `gitdir: ${join(mainRepo, '.git', 'worktrees', 'linked')}\n`);
  assert.equal(b.mainCheckoutOf(linkedTree), mainRepo);
  assert.equal(b.mainCheckoutOf(mainRepo), mainRepo);
  assert.equal(b.claudeMemoryDir({ codeRoot: linkedTree, home: join(tmp, 'h'), env: {} }), b.claudeMemoryDir({ codeRoot: mainRepo, home: join(tmp, 'h'), env: {} }));
  // A `.git` file that is not a worktree pointer (a submodule, or unreadable) leaves the checkout as it is.
  const sub = join(tmp, 'wt', 'sub');
  put(join(tmp, 'wt'), 'modules/sub/HEAD', 'ref');
  put(sub, '.git', `gitdir: ${join(tmp, 'wt', 'modules', 'sub')}\n`);
  assert.equal(b.mainCheckoutOf(sub), sub);
  const memRoot = join(tmp, 'mem-root');
  put(memRoot, 'cv.md', 'cv');
  const memoryDir = join(tmp, 'claude-home', 'projects', '-x', 'memory');
  put(memoryDir, 'MEMORY.md', '- index');
  put(memoryDir, 'notes/feedback.md', 'note');
  put(memoryDir, '.env', 'SECRET=1');
  put(memoryDir, '.MEMORY.md.swp', 'swap');
  const memDest = join(tmp, 'backup', 'mem');
  // Off by default: the memory folder is not read.
  const noMem = b.runBackup({ dataRoot: memRoot, dest: memDest, memoryDir });
  assert.equal(noMem.claudeMemory, undefined);
  assert.equal(existsSync(join(memDest, b.CLAUDE_MEMORY_FOLDER)), false);
  const dryMem = b.runBackup({ dataRoot: memRoot, dest: join(tmp, 'backup', 'mem-dry'), memoryDir, includeClaudeMemory: true, dryRun: true });
  assert.equal(dryMem.claudeMemory, 2);
  assert.equal(existsSync(join(tmp, 'backup', 'mem-dry')), false);
  const withMem = b.runBackup({ dataRoot: memRoot, dest: memDest, memoryDir, includeClaudeMemory: true });
  assert.deepEqual(withMem.failed, []);
  assert.equal(withMem.claudeMemory, 2);
  assert.equal(withMem.found, 3);
  assert.equal(withMem.copied, 2, 'cv.md was already there');
  assert.equal(readFileSync(join(memDest, 'claude-memory', 'MEMORY.md'), 'utf8'), '- index');
  assert.equal(readFileSync(join(memDest, 'claude-memory', 'notes', 'feedback.md'), 'utf8'), 'note');
  assert.equal(existsSync(join(memDest, 'claude-memory', '.env')), false, 'secrets stay out of memory too');
  assert.equal(existsSync(join(memDest, 'claude-memory', '.MEMORY.md.swp')), false);
  // A repeat run copies nothing, and nothing is deleted at the destination.
  rmSync(join(memoryDir, 'notes', 'feedback.md'));
  const againMem = b.runBackup({ dataRoot: memRoot, dest: memDest, memoryDir, includeClaudeMemory: true });
  assert.equal(againMem.copied, 0);
  assert.equal(againMem.claudeMemory, 1);
  assert.equal(existsSync(join(memDest, 'claude-memory', 'notes', 'feedback.md')), true);
  // No memory folder is a warning, not a failure.
  const missing = b.runBackup({ dataRoot: memRoot, dest: memDest, memoryDir: join(tmp, 'no-such', 'memory'), includeClaudeMemory: true });
  assert.deepEqual(missing.failed, []);
  assert.equal(missing.claudeMemory, 0);
  assert.equal(missing.warnings.some((w) => /no Claude memory folder/.test(w)), true);
  // A folder the caller named must exist: that is a failure, not a warning.
  const missingChosen = b.runBackup({ dataRoot: memRoot, dest: memDest, memoryDir: join(tmp, 'no-such', 'memory'), memoryDirChosen: true, includeClaudeMemory: true });
  assert.equal(missingChosen.failed.length, 1);
  assert.match(missingChosen.failed[0].error, /does not exist/);
  // A memory path that is a file, not a folder, is a failure and copies nothing.
  const fileAsMemory = join(tmp, 'memory-is-a-file');
  writeFileSync(fileAsMemory, 'not a folder');
  const notFolder = b.runBackup({ dataRoot: memRoot, dest: join(tmp, 'backup', 'mem-file'), memoryDir: fileAsMemory, includeClaudeMemory: true });
  assert.equal(notFolder.claudeMemory, 0);
  assert.equal(notFolder.failed.length, 1);
  assert.match(notFolder.failed[0].error, /not a folder/);
  // Same size and same mtime is not proof of "unchanged" for memory files: the content is compared too.
  const sameDir = join(tmp, 'claude-same', 'memory');
  put(sameDir, 'MEMORY.md', 'AAAA');
  const sameDest = join(tmp, 'backup', 'mem-same');
  assert.equal(b.runBackup({ dataRoot: memRoot, dest: sameDest, memoryDir: sameDir, includeClaudeMemory: true }).failed.length, 0);
  const keepTime = statSync(join(sameDir, 'MEMORY.md'));
  writeFileSync(join(sameDir, 'MEMORY.md'), 'BBBB');
  utimesSync(join(sameDir, 'MEMORY.md'), keepTime.atime, keepTime.mtime);
  const sameRun = b.runBackup({ dataRoot: memRoot, dest: sameDest, memoryDir: sameDir, includeClaudeMemory: true });
  assert.equal(readFileSync(join(sameDest, 'claude-memory', 'MEMORY.md'), 'utf8'), 'BBBB');
  assert.equal(sameRun.copied, 1, 'only the edited memory file is copied again');
  assert.equal(b.runBackup({ dataRoot: memRoot, dest: sameDest, memoryDir: sameDir, includeClaudeMemory: true }).copied, 0, 'confirmed unchanged files are skipped');
  // A memory folder that cannot be read is a failure with its error code, not "absent".
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const locked = join(tmp, 'claude-locked');
    put(locked, 'memory/MEMORY.md', 'x');
    chmodSync(locked, 0o000);
    try {
      const lockedRun = b.runBackup({ dataRoot: memRoot, dest: join(tmp, 'backup', 'mem-locked'), memoryDir: join(locked, 'memory'), includeClaudeMemory: true });
      assert.equal(lockedRun.failed.length, 1);
      assert.match(lockedRun.failed[0].error, /EACCES/);
      assert.equal(lockedRun.warnings.some((w) => /no Claude memory folder/.test(w)), false);
    } finally {
      chmodSync(locked, 0o755);
    }
  }
  // A fork that declares its own claude-memory path keeps it: the memory copy does not write over it.
  const clashRoot = join(tmp, 'clash-root');
  put(clashRoot, 'cv.md', 'cv');
  put(clashRoot, 'config/local-paths.txt', 'claude-memory/\n');
  put(clashRoot, 'claude-memory/MEMORY.md', 'the fork file');
  const clashDest = join(tmp, 'backup', 'clash');
  assert.equal(b.backupPaths(clashRoot).includes('claude-memory'), true);
  const clash = b.runBackup({ dataRoot: clashRoot, dest: clashDest, memoryDir, includeClaudeMemory: true });
  assert.equal(clash.claudeMemory, 0);
  assert.equal(clash.failed.some((f) => /where the Claude memory copy goes/.test(f.error)), true);
  assert.equal(readFileSync(join(clashDest, 'claude-memory', 'MEMORY.md'), 'utf8'), 'the fork file');
  // A symlinked memory folder is skipped like any other symlink.
  if (process.platform !== 'win32') {
    const linked = join(tmp, 'claude-link', 'memory');
    mkdirSync(join(linked, '..'), { recursive: true });
    symlinkSync(memoryDir, linked);
    const viaLink = b.runBackup({ dataRoot: memRoot, dest: join(tmp, 'backup', 'mem-link'), memoryDir: linked, includeClaudeMemory: true });
    assert.equal(viaLink.claudeMemory, 0);
    assert.equal(viaLink.warnings.some((w) => /it is a symlink/.test(w)), true);
  }
  // The destination and the memory folder must not hold one another.
  assert.throws(() => b.runBackup({ dataRoot: memRoot, dest: join(memoryDir, 'backup'), memoryDir, includeClaudeMemory: true }), /overlaps the Claude memory folder/);
  assert.throws(() => b.runBackup({ dataRoot: memRoot, dest: join(tmp, 'claude-home'), memoryDir, includeClaudeMemory: true }), /overlaps the Claude memory folder/);
  assert.doesNotThrow(() => b.runBackup({ dataRoot: memRoot, dest: join(tmp, 'claude-home'), memoryDir, dryRun: true }));
  pass('--include-claude-memory copies the memory folder to claude-memory/ by the same rules');

  // CLI: the flag reads the memory folder of this checkout under the config dir, synced destinations included.
  const cfg = join(tmp, 'claude-cfg');
  const cliMemory = b.claudeMemoryDir({ env: { CLAUDE_CONFIG_DIR: cfg } });
  put(cliMemory, 'MEMORY.md', '- cli');
  const memEnv = { ...homeEnv, CLAUDE_CONFIG_DIR: cfg };
  const memSyncedDest = join(fakeHome, 'Dropbox', 'Backups', 'with-memory');
  const memCli = spawnSync(NODE, ['backup.mjs', '--dest', memSyncedDest, '--include-claude-memory', '--json'], { cwd: ROOT, env: memEnv, encoding: 'utf8' });
  assert.equal(memCli.status, 0, memCli.stdout + memCli.stderr);
  assert.equal(JSON.parse(memCli.stdout).claudeMemory, 1);
  assert.equal(readFileSync(join(memSyncedDest, 'claude-memory', 'MEMORY.md'), 'utf8'), '- cli');
  // --claude-memory-dir names the folder and implies the copy; a missing one is exit 1.
  const namedDir = join(tmp, 'named-memory');
  put(namedDir, 'MEMORY.md', '- named');
  const namedDest = join(tmp, 'backup', 'named');
  const named = spawnSync(NODE, ['backup.mjs', '--dest', namedDest, '--claude-memory-dir', namedDir, '--json'], { cwd: ROOT, env: memEnv, encoding: 'utf8' });
  assert.equal(named.status, 0, named.stdout + named.stderr);
  assert.equal(readFileSync(join(namedDest, 'claude-memory', 'MEMORY.md'), 'utf8'), '- named');
  const namedMissing = spawnSync(NODE, ['backup.mjs', '--dest', namedDest, '--claude-memory-dir', join(tmp, 'nope'), '--json'], { cwd: ROOT, env: memEnv, encoding: 'utf8' });
  assert.equal(namedMissing.status, 1);
  const namedOverlap = spawnSync(NODE, ['backup.mjs', '--dest', join(namedDir, 'b'), '--claude-memory-dir', namedDir, '--json'], { cwd: ROOT, env: memEnv, encoding: 'utf8' });
  assert.equal(namedOverlap.status, 2);
  // A blank --claude-memory-dir is a usage error, in either spelling, not a silent "no memory".
  for (const blank of [['--claude-memory-dir', ''], ['--claude-memory-dir', '   '], ['--claude-memory-dir=']]) {
    const blankRun = spawnSync(NODE, ['backup.mjs', '--dest', join(tmp, 'backup', 'blank'), ...blank, '--json'], { cwd: ROOT, env: memEnv, encoding: 'utf8' });
    assert.equal(blankRun.status, 2, JSON.stringify(blank) + blankRun.stdout + blankRun.stderr);
    // An empty value, in either spelling, is refused by the shared flag check,
    // which reports on stderr; a value of spaces reaches backup.mjs's own check.
    const shared = blank.length === 1 || blank[1] === '';
    assert.match(shared ? blankRun.stderr : JSON.parse(blankRun.stdout).error, shared ? /requires a value/ : /needs a folder/);
  }
  assert.equal(existsSync(join(tmp, 'backup', 'blank')), false);
  // Memory files do not hide an empty data root.
  const emptyWithMem = spawnSync(NODE, ['backup.mjs', '--dest', join(tmp, 'backup', 'e3'), '--include-claude-memory', '--json'], {
    cwd: ROOT, env: { ...memEnv, CAREER_OPS_ROOT: empty }, encoding: 'utf8',
  });
  assert.equal(emptyWithMem.status, 1);
  assert.equal(JSON.parse(emptyWithMem.stdout).ok, false);
  // A destination inside the memory folder is exit 2.
  const overlap = spawnSync(NODE, ['backup.mjs', '--dest', join(cliMemory, 'b'), '--include-claude-memory', '--json'], { cwd: ROOT, env: memEnv, encoding: 'utf8' });
  assert.equal(overlap.status, 2);
  assert.match(JSON.parse(overlap.stdout).error, /overlaps the Claude memory folder/);
  pass('CLI --include-claude-memory works with a synced destination and keeps the empty-root check');
} catch (e) {
  fail(`backup.mjs: ${e.message}`);
} finally {
  if (ambientProfile === undefined) delete process.env.CAREER_OPS_PROFILE;
  else process.env.CAREER_OPS_PROFILE = ambientProfile;
  rmSync(tmp, { recursive: true, force: true });
}
