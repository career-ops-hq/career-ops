import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importMailDrop } from '../lib/linkedin-mail-drop.mjs';
import { pollLinkedInInbox } from '../lib/linkedin-auto.mjs';

const JOB_ID = '5151515151';

// importMailDrop reads these on every call. Point them at the test's own root
// so nothing lands in this checkout's data/. It passes the scan history path to
// scan.mjs per call, so a later test does not reuse the first test's path.
function withDataEnv(root, fn) {
  const keys = ['CAREER_OPS_SCAN_HISTORY', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_TRACKER'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.CAREER_OPS_SCAN_HISTORY = join(root, 'data', 'scan-history.tsv');
  process.env.CAREER_OPS_PIPELINE = '';
  process.env.CAREER_OPS_TRACKER = '';
  return Promise.resolve().then(fn).finally(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
}

function dropRoot(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const dir = join(root, 'data', 'linkedin-alerts');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'data', 'pipeline.md'), '# Pipeline\n\n## Pending\n\n## Processed\n');
  return { root, dir };
}

test('watch drops select first sightings and share deduplication with email', async (t) => {
  const { root, dir } = dropRoot('linkedin-watch-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const job = (id) => ({
    product: 'linkedin-jobs', kind: 'new', initial: false,
    item: { id: 'linkedin:' + id, url: 'https://www.linkedin.com/jobs/view/' + id + '/',
      title: 'Platform Engineer', employer: 'Example Works', location: 'Remote' },
  });
  const event = job(JOB_ID);
  const data = [event, event, { ...job('12345678'), initial: true },
    { ...job('12345679'), kind: 'updated' }].map(row => JSON.stringify(row)).join('\r\n');
  writeFileSync(join(dir, 'a.tensorust.ndjson'), data);
  writeFileSync(join(dir, 'b.eml'), event.item.url);
  writeFileSync(join(dir, 'other.ndjson'), JSON.stringify(job('12345670')));
  writeFileSync(join(dir, 'c.tensorust.ndjson.part'), JSON.stringify(job('12345671')));
  await withDataEnv(root, async () => {
    const preview = await importMailDrop({ root, dir, dryRun: true });
    assert.equal(preview.added, 1);
    assert.equal(preview.already, 1);
    const first = await importMailDrop({ root, dir });
    assert.equal(first.added, 1);
    assert.equal(first.already, 1);
    assert.ok(existsSync(join(dir, 'imported', 'a.tensorust.ndjson')));
    const pipeline = readFileSync(join(root, 'data', 'pipeline.md'), 'utf8');
    assert.match(pipeline, /Example Works/);
    assert.match(pipeline, /Platform Engineer/);
    assert.doesNotMatch(pipeline, /1234567/);
    writeFileSync(join(dir, 'retry.tensorust.ndjson'), data);
    assert.equal((await importMailDrop({ root, dir })).added, 0);
  });
});

test('invalid watch files stay for correction without importing partial jobs or links from titles', async (t) => {
  const { root, dir } = dropRoot('linkedin-watch-bad-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const url = 'https://www.linkedin.com/jobs/view/' + JOB_ID;
  const event = { product: 'linkedin-jobs', kind: 'new', initial: false,
    item: { id: 'linkedin:' + JOB_ID, url, title: 'https://www.linkedin.com/jobs/view/12345670' } };
  const files = ['{', JSON.stringify({ ...event, product: 'instagram-posts' }),
    JSON.stringify({ ...event, item: { ...event.item, url: url + '9' } })];
  const names = files.map((tail, i) => {
    const name = i + '.tensorust.ndjson';
    writeFileSync(join(dir, name), JSON.stringify(event) + '\n' + tail);
    return name;
  });
  await withDataEnv(root, async () => {
    const result = await importMailDrop({ root, dir });
    assert.equal(result.added, 0);
    assert.deepEqual(result.unreadable, names);
    writeFileSync(join(dir, 'valid.tensorust.ndjson'), JSON.stringify(event));
    assert.equal((await importMailDrop({ root, dir })).added, 1);
    assert.doesNotMatch(readFileSync(join(root, 'data', 'pipeline.md'), 'utf8'), /12345670/);
  });
});

test('the scheduled poll warns when scan history keeps a valid watch drop pending', async (t) => {
  const { root, dir } = dropRoot('linkedin-watch-history-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(dir, 'jobs.tensorust.ndjson');
  writeFileSync(file, JSON.stringify({
    product: 'linkedin-jobs', kind: 'new', initial: false,
    item: { id: 'linkedin:' + JOB_ID, url: 'https://www.linkedin.com/jobs/view/' + JOB_ID },
  }));
  await withDataEnv(root, async () => {
    const history = join(root, 'data', 'scan-history.tsv');
    mkdirSync(history);
    const warnings = [];
    const result = await pollLinkedInInbox(root, { log: line => warnings.push(line) });
    assert.equal(result.drop.historyPending, true);
    assert.match(warnings.join(' '), /scan history could not be updated/);
    assert.equal(existsSync(file), true);
    rmSync(history, { recursive: true });
    const retry = await pollLinkedInInbox(root);
    assert.equal(retry.drop.added, 0);
    assert.equal(existsSync(file), false);
  });
});
