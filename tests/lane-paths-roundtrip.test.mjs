// tests/lane-paths-roundtrip.test.mjs — every lane variable round-trips: a
// write from the CLI, the web or the status hooks lands in the file the others
// read (#9088).
//
// The CLI side runs the real scripts. The web side calls what its routes call:
// the path comes from web/src/lib/core/lane-paths.mjs, the parse from
// pipeline-table.mjs and the inbox write from inbox-skip.mjs, the module
// /api/inbox/skip uses. A relative lane value is the hard case, so each lane is
// set to one: the CLI runs from the code root, as the web starts every core
// script (core-cli.ts), and the web is pointed at that same code root with
// CAREER_OPS_CODE_ROOT.
//
// Each case also checks that nothing landed in the default file under data/.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, NODE } from './helpers.mjs';

// update-system.mjs ships tests/ without web/ (#3269): the web half skips there.
const WEB_LIB = join(ROOT, 'web', 'src', 'lib');
const NO_WEB = !existsSync(join(ROOT, 'web', 'src')) && 'no web/ in this checkout';
const web = (rel) => (NO_WEB ? {} : import(pathToFileURL(join(WEB_LIB, rel)).href));
const { pipelinePath, scanHistoryPath, followupsPath } = await web('core/lane-paths.mjs');
const { parseInbox } = await web('pipeline-table.mjs');
const { setInboxSkip } = await web('inbox-skip.mjs');

const JOB = 'https://www.linkedin.com/jobs/view/1000000001';
const ALERT = `Subject: Jobs for you at Northwind\n\n${JOB}?trk=eml-job_alert\n`;
const HEADER = '# Applications Tracker\n\n'
  + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
  + '|---|---|---|---|---|---|---|---|---|\n';
const ROW = '| 1 | 2026-10-01 | Acme Inc | Platform Engineer | 4.2/5 | Evaluated | ❌ | — | |\n';

/** A data root with a tracker row, and an empty folder standing in for the code root. */
function workspace() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'lane-roundtrip-')));
  const root = join(base, 'root');
  const code = join(base, 'code');
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(code);
  writeFileSync(join(root, 'data', 'applications.md'), HEADER + ROW);
  return { base, root, code };
}

/** process.env without any CAREER_OPS_* a developer may have exported. */
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CAREER_OPS_')));
}

/** Run a core script the way the web does: from the code root. */
function cli(ws, lanes, script, args = [], input = undefined) {
  const r = spawnSync(NODE, [join(ROOT, script), ...args], {
    cwd: ws.code,
    input,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...cleanEnv(), CAREER_OPS_ROOT: ws.root, ...lanes },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Run `fn` as the web process would see the environment. */
async function asWeb(ws, lanes, fn) {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (k.startsWith('CAREER_OPS_')) delete process.env[k];
  Object.assign(process.env, { CAREER_OPS_ROOT: ws.root, CAREER_OPS_CODE_ROOT: ws.code }, lanes);
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);

test('CAREER_OPS_PIPELINE and CAREER_OPS_SCAN_HISTORY: the CLI and the web share each lane file', { skip: NO_WEB }, async () => {
  const ws = workspace();
  try {
    const lanes = { CAREER_OPS_PIPELINE: 'lanes/a/pipeline.md', CAREER_OPS_SCAN_HISTORY: 'lanes/a/scan-history.tsv' };
    const inbox = join(ws.code, 'lanes', 'a', 'pipeline.md');
    const history = join(ws.code, 'lanes', 'a', 'scan-history.tsv');

    // CLI write: linkedin-import adds the job to the inbox and the scan history.
    const imported = cli(ws, lanes, 'linkedin-import.mjs', [], ALERT);
    assert.equal(imported.status, 0, imported.out);
    assert.ok(parseInbox(read(inbox) ?? '').some((j) => j.url === JOB), `CLI inbox write missing from ${inbox}`);
    assert.ok((read(history) ?? '').split('\n').some((line) => line.split('\t')[0] === JOB), `CLI history write missing from ${history}`);

    await asWeb(ws, lanes, async () => {
      // Web read: the paths the web resolves are the files the CLI wrote.
      assert.equal(pipelinePath(ws.root), inbox);
      assert.equal(scanHistoryPath(ws.root), history);
      const row = parseInbox(readFileSync(pipelinePath(ws.root), 'utf8')).find((j) => j.url === JOB);
      assert.ok(row && !row.done, 'the web inbox shows the CLI import as pending');

      // Web write: Skip from the inbox.
      const skipped = await setInboxSkip(pipelinePath(ws.root), JOB, true, { lockModule: join(ROOT, 'pipeline-lock.mjs') });
      assert.ok(skipped.ok && skipped.changed, JSON.stringify(skipped));
    });

    // CLI read: the CLI's Skip finds the web's change (3 = nothing to change;
    // 4 would mean it read an inbox without the row).
    const again = cli(ws, lanes, 'inbox-skip.mjs', ['--url', JOB]);
    assert.equal(again.status, 3, again.out);
    // And the CLI's undo lands where the web reads.
    assert.equal(cli(ws, lanes, 'inbox-skip.mjs', ['--url', JOB, '--undo']).status, 0);
    await asWeb(ws, lanes, () => {
      const row = parseInbox(readFileSync(pipelinePath(ws.root), 'utf8')).find((j) => j.url === JOB);
      assert.ok(row && !row.done, 'the web inbox shows the CLI undo');
    });

    // CLI read of the history lane: the retention pass counts the imported row.
    const pruned = cli(ws, lanes, 'detect-reposts.mjs', ['--retain-days', '3650', '--dry-run']);
    assert.match(pruned.out, /scan-history prune: 1 row\(s\) read/, pruned.out);

    assert.equal(read(join(ws.root, 'data', 'pipeline.md')), null, 'nothing in the default inbox');
    assert.equal(read(join(ws.root, 'data', 'scan-history.tsv')), null, 'nothing in the default history');
  } finally {
    rmSync(ws.base, { recursive: true, force: true });
  }
});

/** set-status moves row #1 to Applied; the status hook seeds its follow-up pin. */
function applyRowOne(ws, lanes) {
  const r = cli(ws, lanes, 'set-status.mjs', ['1', 'Applied']);
  assert.equal(r.status, 0, r.out);
}

/** followup-cadence --json, the reader that decides what is due. */
function cadenceEntry(ws, lanes) {
  const r = cli(ws, lanes, 'followup-cadence.mjs', ['--json']);
  assert.equal(r.status, 0, r.out);
  return JSON.parse(r.out.slice(r.out.indexOf('{'))).entries.find((e) => e.num === 1);
}

/** Log one follow-up for #1 at `file`, as POST /api/followups/log appends it. */
function webLogFollowup(file) {
  const text = read(file) ?? '';
  writeFileSync(file, `${text}\n| num | appNum | date | company | role | channel | contact | notes |\n|---|---|---|---|---|---|---|---|\n| 1 | 1 | 2026-10-05 | Acme Inc | Platform Engineer | Email | Pat | nudge |\n`);
}

for (const [label, lanes, expected] of [
  ['CAREER_OPS_FOLLOWUPS', (ws) => ({ CAREER_OPS_FOLLOWUPS: 'lanes/b/follow-ups.md' }), (ws) => join(ws.code, 'lanes', 'b', 'follow-ups.md')],
  ['CAREER_OPS_TRACKER', (ws) => ({ CAREER_OPS_TRACKER: join(ws.base, 'elsewhere', 'applications.md') }), (ws) => join(ws.base, 'elsewhere', 'follow-ups.md')],
]) {
  test(`${label}: a follow-up from the status hooks, the CLI or the web lands where the others read`, { skip: NO_WEB }, async () => {
    const ws = workspace();
    try {
      const env = lanes(ws);
      const file = expected(ws);
      if (env.CAREER_OPS_TRACKER) {
        mkdirSync(join(ws.base, 'elsewhere'));
        writeFileSync(env.CAREER_OPS_TRACKER, HEADER + ROW);
        rmSync(join(ws.root, 'data', 'applications.md'));
      }

      // Status hooks write: the Applied transition seeds the pin.
      applyRowOne(ws, env);
      assert.match(read(file) ?? '', /next #1 \d{4}-\d{2}-\d{2}/, `the pin is missing from ${file}`);

      // CLI read: the seeder finds the hook's pin instead of seeding a second
      // one in another file.
      const reseed = cli(ws, env, 'followup-seed.mjs', ['1', '--json']);
      assert.equal(reseed.status, 0, reseed.out);
      assert.equal(JSON.parse(reseed.out).reason, 'already-seeded', reseed.out);
      assert.equal(cadenceEntry(ws, env)?.followupCount, 0, 'followup-cadence lists #1 with nothing logged yet');

      await asWeb(ws, env, () => {
        // Web read, then a web write to the same file.
        assert.equal(followupsPath(ws.root), file);
        webLogFollowup(followupsPath(ws.root));
      });

      // CLI read of the web's write.
      assert.equal(cadenceEntry(ws, env).followupCount, 1, 'followup-cadence counts the follow-up the web logged');
      assert.equal(read(join(ws.root, 'data', 'follow-ups.md')), null, 'nothing in the default follow-up log');
    } finally {
      rmSync(ws.base, { recursive: true, force: true });
    }
  });
}

test('CAREER_OPS_TRACKER: a contact saved by the CLI is read where the tracker moved', () => {
  const ws = workspace();
  try {
    const tracker = join(ws.base, 'elsewhere', 'applications.md');
    mkdirSync(join(ws.base, 'elsewhere'));
    writeFileSync(tracker, HEADER + ROW);
    rmSync(join(ws.root, 'data', 'applications.md'));
    const env = { CAREER_OPS_TRACKER: tracker };
    const email = join(ws.base, 'reply.txt');
    writeFileSync(email, 'Subject: Next steps\nFrom: Jane Doe <jane@acme.example>\n\nThanks for applying.\n');

    // CLI write.
    const saved = cli(ws, env, 'contact-extract.mjs', ['--file', email, '--company', 'Acme Inc', '--tracker', '1', '--yes']);
    assert.equal(saved.status, 0, saved.out);
    const contacts = join(ws.base, 'elsewhere', 'contacts.tsv');
    assert.match(read(contacts) ?? '', /Jane Doe\tAcme Inc\t/, `the contact is missing from ${contacts}`);

    // CLI reads: the phonebook and tracker.mjs's delete notice both find it.
    assert.match(cli(ws, env, 'contacts.mjs', ['--summary']).out, /Jane Doe/);
    const notice = cli(ws, env, 'tracker.mjs', ['delete', '--num', '1']);
    assert.match(notice.out, /1 contact for #1 in /, notice.out);

    assert.equal(read(join(ws.root, 'data', 'contacts.tsv')), null, 'nothing in the default contacts ledger');
  } finally {
    rmSync(ws.base, { recursive: true, force: true });
  }
});
