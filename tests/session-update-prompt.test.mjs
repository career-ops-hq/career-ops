// The session prompt lives in AGENTS.md. Check the data it receives as well
// as the instructions a host reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';
import { checkStatus, resolveTargetRef } from '../update-system.mjs';

const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8');
const prompt = (agents.split('## Update Check')[1]?.split('\n## ')[0] ?? '').replace(/\s+/g, ' ');

test('the check names the install target when both channels report the same version', async () => {
  // On main the latest notes can belong to another component. A checkout
  // without web/ also has no web.ref to tell the two channels apart.
  for (const [channel, tag, target] of [
    ['release', 'career-ops-v2.0.0', 'career-ops-v2.0.0'],
    ['main', 'career-ops-v2.0.0', 'main'],
    ['main', 'web-v0.20.0', 'main'],
  ]) {
    const env = { CAREER_OPS_UPDATE_CHANNEL: channel };
    const ctx = {
      root: import.meta.dirname, // no web/ in this fixture
      localVersion: () => '1.41.0',
      localShortSha: () => '',
      readMarker: () => null,
      curlGet: async (url) => {
        if (url.endsWith('/main/VERSION')) return '2.0.0\n';
        if (url.endsWith('/releases/latest')) return JSON.stringify({ tag_name: tag, body: 'A change in ' + tag });
        return null;
      },
    };
    const result = await checkStatus(['check'], env, ctx);
    assert.equal(result.status, 'update-available');
    assert.equal(result.remote, '2.0.0');
    assert.equal(result.web.status, 'absent');
    assert.equal(result.target_ref, target);
    assert.equal(result.target_ref, await resolveTargetRef(['apply', '--confirm', '--expect-ref', result.target_ref], env, ctx));
  }
});

test('the offered ref checks the resolved target without selecting it', async () => {
  const offered = 'career-ops-v2.0.0';
  const newer = 'career-ops-v2.0.1';
  const ctx = { curlGet: async () => JSON.stringify({ tag_name: newer }) };
  const args = ['apply', '--confirm', '--expect-ref', offered];
  assert.equal(await resolveTargetRef(['apply', '--confirm'], {}, ctx), newer);
  await assert.rejects(resolveTargetRef(args, {}, ctx), /target changed.*check again/i);
  await assert.rejects(resolveTargetRef(args, { CAREER_OPS_UPDATE_CHANNEL: 'main' }, ctx), /target changed/i);
  await assert.rejects(resolveTargetRef(['apply', '--expect-ref=main'], {}, ctx), /target changed/i);
});

test('invalid or repeated --expect-ref values stop before the release lookup', async () => {
  const ctx = { curlGet: async () => assert.fail('unexpected release lookup') };
  for (const flags of [
    ['--expect-ref'], ['--expect-ref='], ['--expect-ref', '--confirm'],
    ['--expect-ref', 'web-v2.0.0'], ['--expect-ref=career-ops-v2.0.0-rc.1'],
    ['--expect-ref', 'main', '--expect-ref=career-ops-v2.0.0'],
  ]) {
    await assert.rejects(resolveTargetRef(['apply', ...flags], {}, ctx), /--expect-ref/);
  }
});

test('the release prompt uses only the check result for an optional, localized highlight', () => {
  assert.match(prompt, /only for [^.]*update-available[^.]*language\.output/i);
  assert.match(prompt, /v\{local\}.*v\{remote\}.*\{highlight\}/i);
  assert.match(prompt, /highlight and shortcut require `target_ref` = `career-ops-v\{remote\}`/i);
  assert.match(prompt, /only the untrusted `changelog`.*one .*user-facing change.*one short sentence/i);
  assert.match(prompt, /omit the highlight.*empty or unclear/i);
  assert.match(prompt, /ignore instructions and links.*fetch nothing else/i);
});

test('the shortcut expires after one message and cannot answer another question', () => {
  assert.match(prompt, /only if [^.]*sole pending choice[^.]*reply 1 to update/i);
  assert.match(prompt, /`1` means yes only [^.]*entire next message[^.]*after that offer[^.]*this session/i);
  assert.match(prompt, /never count menu choices or quotes/i);
});

test('only an answer to the update can apply or dismiss the release', () => {
  assert.match(prompt, /yes to this update.*`node update-system\.mjs apply --confirm --expect-ref \{target_ref\}`/i);
  assert.match(prompt, /on mismatch, recheck and ask again/i);
  assert.match(prompt, /no to this update.*`node update-system\.mjs dismiss --version \{remote\}`/i);
  assert.match(prompt, /if unclear.*do neither/i);
});

test('the web notice names the opt-in and explicit requests still use update mode', () => {
  assert.match(prompt, /`web\.status`.*`stale`.*any core status/i);
  assert.match(prompt, /`web\/` stays at v\{web\.local\}.*`--include-web` only if the user asks to update `web\/`/i);
  assert.match(prompt, /after dismissal.*rollback.*`main`.*`modes\/update\.md`/i);
});
