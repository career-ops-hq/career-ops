/**
 * updater-check-web-staleness.test.mjs — `check` reports a web/ that is behind
 * the web/ its target ships (#3269, warning-only first stage).
 *
 * web/ is its own release component and is in no updater manifest, so a plain
 * `apply` never updates it: an install cloned at an older release keeps that
 * web/ while the core moves on (`apply --include-web --confirm` is the opt-in
 * that does, tests/updater-web-component.test.mjs). Before this, `check` answered `up-to-date` from VERSION
 * alone, on both channels, with nothing about web/. It now carries a `web`
 * object comparing the installed web/package.json version with the target's:
 * absent | current | stale | ahead | unknown. `status` keeps its meaning (the
 * core), and nothing here updates web/.
 *
 * Sections 1-4 drive checkStatus() and its helpers through their ctx seams
 * (curlGet, root, localVersion, readMarker), with no network. Section 5 runs the
 * real `node update-system.mjs check` in a fixture checkout, with a fake `curl`
 * first on PATH, and asserts stdout, stderr, the exit code, that nothing in the
 * checkout changed, and that a separate data root is not read for web/.
 */

import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, chmodSync } from 'fs';
import { spawnSync, execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { delimiter, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { pass, fail, warn, NODE, ROOT, rmSync, hermeticGitEnv, makeUpdaterRepo } from './helpers.mjs';
import { checkStatus, installedWebVersion, webComponentStatus, webPackageVersion, webStaleNotice } from '../update-system.mjs';

console.log('\n🧪 Testing update check reports a stale web/ (#3269)...');

const RELEASE = (tag) => JSON.stringify({ tag_name: tag, published_at: '2026-12-01T12:00:00Z', body: 'notes' });
const PKG = (version) => JSON.stringify({ name: 'career-ops-web', version, private: true }, null, 2);
const TAG_WEB = (tag) => `/refs/tags/${tag}/web/package.json`;
const MAIN_WEB = '/refs/heads/main/web/package.json';

const scratch = [];
function codeRoot({ web } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'co-web-stale-'));
  scratch.push(dir);
  if (web !== undefined) {
    mkdirSync(join(dir, 'web'));
    if (web !== null) writeFileSync(join(dir, 'web', 'package.json'), web);
  }
  return dir;
}

/** A curlGet double: `answers` maps a URL substring to a body; any other URL fails. Records every URL. */
function fakeCurl(answers = {}, reason = '22') {
  const urls = [];
  const fn = async (url, _extra, onError = () => {}) => {
    urls.push(url);
    for (const [needle, body] of Object.entries(answers)) if (url.includes(needle)) return body;
    onError(reason);
    return null;
  };
  return { fn, urls };
}

const releaseCheck = (argv, { root, curl, local = '1.41.0', marker = null }) =>
  checkStatus(argv, {}, { curlGet: curl.fn, root, localVersion: () => local, localShortSha: () => 'abc1234', readMarker: () => marker });

try {
  // ── 1. webPackageVersion / installedWebVersion ──────────────────────────
  {
    const cases = [
      [PKG('0.19.0'), '0.19.0'],
      [PKG(' 0.19.0 '), '0.19.0'],
      [PKG('0.20.0-rc.1'), ''],
      [PKG(''), ''],
      [JSON.stringify({ name: 'x' }), ''],
      ['not json', ''],
      [null, ''],
    ];
    const bad = cases.filter(([text, want]) => webPackageVersion(text) !== want);
    if (bad.length === 0) pass('webPackageVersion reads exactly X.Y.Z and nothing else');
    else fail(`webPackageVersion misread: ${JSON.stringify(bad)}`);

    const absent = installedWebVersion(codeRoot());
    if (absent.present === false) pass('no web/ in the code root → not present');
    else fail(`no web/ → ${JSON.stringify(absent)}`);
    const noPkg = installedWebVersion(codeRoot({ web: null }));
    if (noPkg.present && noPkg.version === '' && /web\/package\.json/.test(noPkg.detail)) pass('web/ without package.json → present, version unreadable, with a detail');
    else fail(`web/ without package.json → ${JSON.stringify(noPkg)}`);
    const ok = installedWebVersion(codeRoot({ web: PKG('0.16.0') }));
    if (ok.present && ok.version === '0.16.0') pass('web/package.json 0.16.0 → installed 0.16.0');
    else fail(`web/package.json 0.16.0 → ${JSON.stringify(ok)}`);
  }

  // ── 2. Release channel ──────────────────────────────────────────────────
  // 2a. Current core, current web: no warning.
  {
    const curl = fakeCurl({ '/releases/latest': RELEASE('career-ops-v1.41.0'), [TAG_WEB('career-ops-v1.41.0')]: PKG('0.19.0') });
    const res = await releaseCheck(['check'], { root: codeRoot({ web: PKG('0.19.0') }), curl });
    if (res.status === 'up-to-date' && res.web?.status === 'current' && res.web.local === '0.19.0' && res.web.remote === '0.19.0') {
      pass('current core + current web → up-to-date, web current');
    } else {
      fail(`current core + current web → ${JSON.stringify(res)}`);
    }
    if (webStaleNotice(res) === '') pass('current web → no stale notice');
    else fail('current web printed a stale notice');
  }

  // 2b. Current core, outdated web: the reported bug.
  {
    const curl = fakeCurl({ '/releases/latest': RELEASE('career-ops-v1.41.0'), [TAG_WEB('career-ops-v1.41.0')]: PKG('0.19.0') });
    const res = await releaseCheck(['check'], { root: codeRoot({ web: PKG('0.16.0') }), curl });
    const want = { status: 'stale', local: '0.16.0', remote: '0.19.0', ref: 'career-ops-v1.41.0' };
    if (res.status === 'up-to-date' && JSON.stringify(res.web) === JSON.stringify(want)) {
      pass('current core + web 0.16.0 (release ships 0.19.0) → web stale, core status unchanged');
    } else {
      fail(`current core + stale web → ${JSON.stringify(res)}`);
    }
    // The existing fields keep their values and meaning.
    const { web: _web, ...core } = res;
    if (JSON.stringify(core) === JSON.stringify({ status: 'up-to-date', local: '1.41.0', remote: '1.41.0', local_sha: 'abc1234' })) {
      pass('existing fields are unchanged beside web');
    } else {
      fail(`existing fields changed: ${JSON.stringify(core)}`);
    }
    // Exactly two reads: the release, and the web/ that release tag ships. Never main.
    if (curl.urls.length === 2 && curl.urls[0].includes('/releases/latest') && curl.urls[1].endsWith(TAG_WEB('career-ops-v1.41.0'))) {
      pass('the release channel reads web/package.json at the release tag, and nothing from main');
    } else {
      fail(`release channel asked: ${JSON.stringify(curl.urls)}`);
    }
    const notice = webStaleNotice(res);
    if (/web\/ is behind/.test(notice) && notice.includes('0.16.0') && notice.includes('0.19.0') && notice.includes('career-ops-v1.41.0')
      && /plain update-system\.mjs apply leaves web\//.test(notice) && notice.includes('apply --include-web --confirm')
      && notice.includes('docs/SCRIPTS.md')) {
      pass('the stale notice names both versions, the target, that a plain apply leaves web/, the opt-in command, and where the steps are');
    } else {
      fail(`stale notice: ${JSON.stringify(notice)}`);
    }
    if (!/updated|up to date\./i.test(notice.replace('bring it up to date', ''))) pass('the notice never claims web/ was updated');
    else fail(`notice claims an update: ${notice}`);
  }

  // 2c. Older core and outdated web: both reported, against the release on offer.
  {
    const curl = fakeCurl({ '/releases/latest': RELEASE('career-ops-v1.41.0'), [TAG_WEB('career-ops-v1.41.0')]: PKG('0.19.0') });
    const res = await releaseCheck(['check'], { root: codeRoot({ web: PKG('0.16.0') }), curl, local: '1.38.0' });
    if (res.status === 'update-available' && res.reason === 'version-changed' && res.remote === '1.41.0'
      && res.web?.status === 'stale' && res.web.ref === 'career-ops-v1.41.0' && res.web.remote === '0.19.0') {
      pass('older core + older web → update-available and web stale against the offered release');
    } else {
      fail(`older core + older web → ${JSON.stringify(res)}`);
    }
  }

  // 2d. A dismissed release still reports a stale web/.
  {
    const curl = fakeCurl({ '/releases/latest': RELEASE('career-ops-v1.41.0'), [TAG_WEB('career-ops-v1.41.0')]: PKG('0.19.0') });
    const marker = JSON.stringify({ version: '1.41.0', at: '2026-12-02T00:00:00Z' });
    const res = await releaseCheck(['check'], { root: codeRoot({ web: PKG('0.16.0') }), curl, local: '1.38.0', marker });
    if (res.status === 'dismissed' && res.web?.status === 'stale') pass('dismissed core release → web staleness still reported');
    else fail(`dismissed → ${JSON.stringify(res)}`);
  }

  // 2e. No web/ at all: absent, never stale, and no network read for it.
  {
    const curl = fakeCurl({ '/releases/latest': RELEASE('career-ops-v1.41.0'), [TAG_WEB('career-ops-v1.41.0')]: PKG('0.19.0') });
    const res = await releaseCheck(['check'], { root: codeRoot(), curl });
    if (res.status === 'up-to-date' && JSON.stringify(res.web) === '{"status":"absent"}') pass('no web/ → web absent, not stale');
    else fail(`no web/ → ${JSON.stringify(res)}`);
    if (curl.urls.length === 1) pass('no web/ → web/package.json is never fetched');
    else fail(`no web/ still fetched: ${JSON.stringify(curl.urls)}`);
  }

  // 2f. Unverifiable on either side: unknown with a detail, never stale.
  {
    const unknowns = [
      ['local web/package.json missing', codeRoot({ web: null }), { [TAG_WEB('career-ops-v1.41.0')]: PKG('0.19.0') }, false],
      ['local version not X.Y.Z', codeRoot({ web: PKG('0.16.0-dev') }), { [TAG_WEB('career-ops-v1.41.0')]: PKG('0.19.0') }, false],
      ["target's web/package.json unreachable", codeRoot({ web: PKG('0.16.0') }), {}, true],
      ["target's web/package.json unparseable", codeRoot({ web: PKG('0.16.0') }), { [TAG_WEB('career-ops-v1.41.0')]: '<html>rate limited</html>' }, true],
    ];
    for (const [label, root, webAnswers, fetches] of unknowns) {
      const curl = fakeCurl({ '/releases/latest': RELEASE('career-ops-v1.41.0'), ...webAnswers });
      const res = await releaseCheck(['check'], { root, curl });
      const fetched = curl.urls.some((u) => u.endsWith('/web/package.json'));
      if (res.status === 'up-to-date' && res.web?.status === 'unknown' && typeof res.web.detail === 'string' && res.web.detail && fetched === fetches) {
        pass(`${label} → web unknown with a detail`);
      } else {
        fail(`${label} → ${JSON.stringify(res)} (fetched web: ${fetched})`);
      }
      if (webStaleNotice(res) === '') pass(`${label} → no stale notice`);
      else fail(`${label} printed a stale notice`);
    }
  }

  // 2g. A checkout ahead of the release: not stale.
  {
    const curl = fakeCurl({ '/releases/latest': RELEASE('career-ops-v1.41.0'), [TAG_WEB('career-ops-v1.41.0')]: PKG('0.19.0') });
    const res = await releaseCheck(['check'], { root: codeRoot({ web: PKG('0.20.0') }), curl, local: '1.42.0' });
    if (res.status === 'up-to-date' && res.web?.status === 'ahead') pass('web newer than the release → ahead, not stale');
    else fail(`web ahead → ${JSON.stringify(res)}`);
  }

  // 2h. No resolved target: the existing quiet statuses carry no web field.
  {
    for (const [answer, status] of [[null, 'offline'], [RELEASE('web-v0.19.0'), 'no-remote-version']]) {
      const curl = fakeCurl(answer === null ? {} : { '/releases/latest': answer });
      const res = await releaseCheck(['check'], { root: codeRoot({ web: PKG('0.16.0') }), curl });
      if (res.status === status && !('web' in res) && curl.urls.length === 1) pass(`${status} → unchanged, no web field, no web fetch`);
      else fail(`${status} → ${JSON.stringify(res)} after ${JSON.stringify(curl.urls)}`);
    }
  }

  // ── 3. Main channel ─────────────────────────────────────────────────────
  // The version and commit lookups answer so the core is up to date; the
  // ref API names this checkout's own HEAD, so no drift fetch runs.
  {
    let HEAD = '';
    try {
      HEAD = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch { /* not a git checkout: the version comparison alone decides */ }
    const mainAnswers = (webBody) => ({
      '/main/VERSION': '1.41.0 # x-release-please-version\n',
      '/releases/latest': RELEASE('career-ops-v1.41.0'),
      '/git/ref/heads/main': JSON.stringify({ object: { sha: HEAD || 'f'.repeat(40) } }),
      [MAIN_WEB]: webBody,
    });
    const mainCheck = (root, curl) => checkStatus(['check', '--channel', 'main'], {}, {
      curlGet: curl.fn, root, localVersion: () => '1.41.0', readMarker: () => null, gitRemoteVersion: () => ({ ok: false, detail: 'x' }),
    });

    const stale = fakeCurl(mainAnswers(PKG('0.19.0')));
    const res = await mainCheck(codeRoot({ web: PKG('0.16.0') }), stale);
    if (res.web?.status === 'stale' && res.web.ref === 'main' && res.web.remote === '0.19.0' && stale.urls.some((u) => u.endsWith(MAIN_WEB))) {
      pass("--channel main compares web/ with main's web/package.json");
    } else {
      fail(`--channel main, stale web → ${JSON.stringify(res)} after ${JSON.stringify(stale.urls)}`);
    }
    if (HEAD && res.status === 'up-to-date') pass('--channel main: a stale web/ leaves the core status as it was (up-to-date)');
    else if (!HEAD) pass('--channel main: no git checkout here, core status not asserted');
    else fail(`--channel main core status → ${res.status}`);
    if (!stale.urls.some((u) => u.includes('/refs/tags/'))) pass('--channel main never reads a release tag for web/');
    else fail(`--channel main read a tag: ${JSON.stringify(stale.urls)}`);

    const current = fakeCurl(mainAnswers(PKG('0.19.0')));
    const ok = await mainCheck(codeRoot({ web: PKG('0.19.0') }), current);
    if (ok.web?.status === 'current') pass('--channel main, same web version → current');
    else fail(`--channel main, current web → ${JSON.stringify(ok)}`);

    const absent = fakeCurl(mainAnswers(PKG('0.19.0')));
    const none = await mainCheck(codeRoot(), absent);
    if (none.web?.status === 'absent' && !absent.urls.some((u) => u.endsWith(MAIN_WEB))) pass('--channel main, no web/ → absent, not fetched');
    else fail(`--channel main, no web/ → ${JSON.stringify(none)}`);
  }

  // ── 4. webComponentStatus never throws on an unexpected ref ─────────────
  {
    let res = null, threw = null;
    try { res = await webComponentStatus('web-v0.19.0', { root: codeRoot({ web: PKG('0.16.0') }), curlGet: async () => PKG('0.19.0') }); } catch (err) { threw = err; }
    if (!threw && res.status === 'unknown') pass('a ref that is neither main nor a release tag → unknown, never a throw or a fetch');
    else fail(`unexpected ref → ${threw ? 'threw ' + threw.message : JSON.stringify(res)}`);
  }

  // ── 5. The real CLI: `node update-system.mjs check` in a fixture checkout ─
  // curl is replaced by a script first on PATH. Windows resolves execFile('curl')
  // to curl.exe only, so a script cannot stand in there; sections 1-4 cover the
  // same logic on every platform.
  if (process.platform === 'win32') {
    warn('skipping the CLI section on Windows: a fake curl on PATH needs a POSIX shell');
  } else {
    const bin = mkdtempSync(join(tmpdir(), 'co-web-stale-bin-'));
    scratch.push(bin);
    const responder = join(bin, 'fake-curl.mjs');
    writeFileSync(responder, [
      "import { existsSync, readFileSync } from 'fs';",
      "import { join } from 'path';",
      'const url = process.argv[process.argv.length - 1];',
      'const map = JSON.parse(readFileSync(process.env.CO_FAKE_CURL_MAP, "utf-8"));',
      // No exit call: an unmatched URL fails the way `curl --fail` does (22).
      'const hit = Object.entries(map).find(([needle, file]) => url.includes(needle) && existsSync(file));',
      'if (hit) process.stdout.write(readFileSync(hit[1]));',
      'else process.exitCode = 22;',
      '',
    ].join('\n'));
    const fakeCurlPath = join(bin, 'curl');
    writeFileSync(fakeCurlPath, `#!/bin/sh\nexec "${NODE}" "${responder}" "$@"\n`);
    chmodSync(fakeCurlPath, 0o755);

    const fixture = () => {
      const { dir, g } = makeUpdaterRepo({ prefix: 'co-web-stale-cli-' });
      scratch.push(dir);
      copyFileSync(join(ROOT, 'update-system.mjs'), join(dir, 'update-system.mjs'));
      writeFileSync(join(dir, 'VERSION'), '1.41.0 # x-release-please-version\n');
      mkdirSync(join(dir, 'web'));
      writeFileSync(join(dir, 'web', 'package.json'), PKG('0.16.0'));
      g('add', '.');
      g('commit', '-q', '-m', 'fixture: core 1.41.0, web/ left at 0.16.0');
      const answers = join(dir, '.git', 'co-answers');
      mkdirSync(answers);
      writeFileSync(join(answers, 'release.json'), RELEASE('career-ops-v1.41.0'));
      writeFileSync(join(answers, 'web.json'), PKG('0.19.0'));
      writeFileSync(join(answers, 'map.json'), JSON.stringify({
        '/releases/latest': join(answers, 'release.json'),
        [TAG_WEB('career-ops-v1.41.0')]: join(answers, 'web.json'),
      }));
      return { dir, g, map: join(answers, 'map.json') };
    };

    const run = (fx, extraEnv = {}) => {
      const env = {
        ...hermeticGitEnv(join(fx.dir, '.git', 'co-hermetic-gitconfig')),
        GIT_CEILING_DIRECTORIES: dirname(fx.dir),
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        CO_FAKE_CURL_MAP: fx.map,
        ...extraEnv,
      };
      delete env.CAREER_OPS_UPDATE_CHANNEL;
      delete env.CAREER_OPS_UPDATE_IN_WORKTREE;
      const res = spawnSync(NODE, ['update-system.mjs', 'check'], { cwd: fx.dir, encoding: 'utf-8', timeout: 60000, env });
      const lines = res.stdout.trim().split('\n');
      let out;
      try { out = JSON.parse(res.stdout); } catch { out = undefined; }
      return { res, out, lines };
    };

    const snapshot = (fx) => {
      const status = fx.g('status', '--porcelain', '--ignored', '--untracked-files=all');
      const head = fx.g('rev-parse', 'HEAD');
      const refs = fx.g('for-each-ref', '--format=%(refname) %(objectname)');
      const web = createHash('sha256').update(readFileSync(join(fx.dir, 'web', 'package.json'))).digest('hex');
      return JSON.stringify({ status, head, refs, web });
    };

    const fx = fixture();
    const before = snapshot(fx);
    const first = run(fx);
    if (first.res.status === 0) pass('CLI check exits 0 with a stale web/ (exit code unchanged)');
    else fail(`CLI check exit ${first.res.status}: ${first.res.stderr}`);
    if (first.lines.length === 1 && first.out) pass('CLI stdout is exactly one JSON line');
    else fail(`CLI stdout is not one JSON line: ${JSON.stringify(first.res.stdout)}`);
    if (first.out?.status === 'up-to-date' && first.out.web?.status === 'stale' && first.out.web.local === '0.16.0' && first.out.web.remote === '0.19.0' && first.out.web.ref === 'career-ops-v1.41.0') {
      pass('CLI JSON: core up-to-date, web stale 0.16.0 → 0.19.0 at career-ops-v1.41.0');
    } else {
      fail(`CLI JSON → ${first.res.stdout}`);
    }
    if (/web\/ is behind/.test(first.res.stderr) && first.res.stderr.includes('0.19.0')) pass('CLI prints the stale notice on stderr');
    else fail(`CLI stderr → ${JSON.stringify(first.res.stderr)}`);

    const second = run(fx);
    if (second.res.stdout === first.res.stdout && second.res.stderr === first.res.stderr) pass('a repeated check gives the same answer');
    else fail(`repeated check differs: ${second.res.stdout} vs ${first.res.stdout}`);
    if (snapshot(fx) === before) pass('check changed nothing: status, HEAD, refs and web/ are as before');
    else fail(`check mutated the checkout:\n${before}\n${snapshot(fx)}`);

    // A separate data root holding its own web/ must not be what check reads.
    const dataRoot = mkdtempSync(join(tmpdir(), 'co-web-stale-data-'));
    scratch.push(dataRoot);
    mkdirSync(join(dataRoot, 'web'));
    writeFileSync(join(dataRoot, 'web', 'package.json'), PKG('0.19.0'));
    writeFileSync(join(dataRoot, '.career-ops-data'), '');
    for (const envName of ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_ROOT']) {
      const split = run(fx, { [envName]: dataRoot });
      if (split.out?.web?.status === 'stale' && split.out.web.local === '0.16.0') pass(`${envName} set → web/ is read from the code root, not the data root`);
      else fail(`${envName} set → ${split.res.stdout} ${split.res.stderr}`);
    }
    if (snapshot(fx) === before) pass('checks with a separate data root changed nothing in the checkout');
    else fail('checks with a separate data root mutated the checkout');

    // A current web/: no notice, web current.
    writeFileSync(join(fx.dir, 'web', 'package.json'), PKG('0.19.0'));
    const current = run(fx);
    if (current.out?.web?.status === 'current' && current.res.stderr === '') pass('CLI with a current web/ → web current, nothing on stderr');
    else fail(`CLI with current web/ → ${current.res.stdout} / ${JSON.stringify(current.res.stderr)}`);
  }
} finally {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
}
