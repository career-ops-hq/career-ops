// tests/verify-cv-facts-strict-source.test.mjs — --strict-source (#6792): the
// sources alone decide what is supported, so config allowances clear nothing,
// while forbidden and advisory phrase checks still run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { verifyFacts } from '../verify-cv-facts.mjs';

const ROOT = join(import.meta.dirname, '..');
const dir = mkdtempSync(join(tmpdir(), 'vcf-strict-'));
const source = join(dir, 'cv.md');
writeFileSync(source, '# CV\n\n- Led a team of 4 engineers.\n');
const cfg = (obj) => { const p = join(dir, `c${Math.random()}.json`); writeFileSync(p, JSON.stringify(obj)); return p; };
const META = '<meta name="career-ops-fact-policy" content="strict-source">';
const doc = (text, meta = META) => { const p = join(dir, `t${Math.random()}.html`); writeFileSync(p, `<html><head>${meta}</head><body><p>${text}</p></body></html>`); return p; };
const cli = (target, config, ...extra) => {
  const r = spawnSync(process.execPath, [join(ROOT, 'verify-cv-facts.mjs'), target, '--source', source, '--config', config, ...extra], { encoding: 'utf-8', timeout: 30000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const run = (text, config, strictSource) => verifyFacts(text, { sourcePaths: [source], configPath: config, strictSource });

test('allow_metrics clears a metric by default and not with strictSource', () => {
  const text = 'Led a team of 4 engineers and cut latency by 30%.';
  const config = cfg({ allow_metrics: ['30%'] });
  assert.equal(run(text, config).invented.length, 0);
  assert.ok(run(text, config, true).invented.length > 0);
});

test('allow_facts clears a named fact by default and not with strictSource', () => {
  const text = 'Led a team of 4 engineers using Kubernetes.';
  const config = cfg({ allow_facts: ['kubernetes'] });
  const strict = run(text, config, true);
  assert.equal(run(text, config).unsupportedFacts.length, 0);
  assert.ok(strict.unsupportedFacts.length + strict.invented.length > 0, JSON.stringify(strict));
});

test('allow_swaps clears a verb swap by default and not with strictSource', () => {
  const src = join(dir, 'swap.md');
  writeFileSync(src, '# CV\n\n## Experience\n\n### Acme\n\n- Used Kafka for event streaming.\n');
  const text = '<html><body><li>Led a Kafka migration for event streaming.</li></body></html>';
  const config = cfg({ allow_swaps: ['used -> led'] });
  const go = strictSource => verifyFacts(text, { sourcePaths: [src], configPath: config, strictSource });
  assert.equal(go(false).unsupportedFacts.length, 0, JSON.stringify(go(false)));
  assert.ok(go(true).unsupportedFacts.length > 0, JSON.stringify(go(true)));
});

test('forbidden and warn phrases still run with strictSource', () => {
  const config = cfg({ allow_facts: ['x'], forbidden_phrases: ['rockstar'], warn_phrases: ['synergy'] });
  assert.ok(run('Led a team of 4 engineers, a rockstar.', config, true).forbidden.length > 0);
  assert.notEqual(run('Led a team of 4 engineers with synergy.', config, true).verdict, 'pass');
});

test('CLI: --strict-source blocks an allow_facts-only claim, and default still passes', () => {
  const target = doc('Led a team of 4 engineers and cut latency by 30%.');
  const config = cfg({ allow_metrics: ['30%'] });
  assert.equal(cli(target, config).status, 0);
  assert.equal(cli(target, config, '--strict-source').status, 1);
});

test('CLI: an allowances-only config with --strict-source is not reported as missing', () => {
  const config = cfg({ allow_metrics: [], allow_facts: ['x'], allow_swaps: [] });
  const r = cli(doc('Led a team of 4 engineers.'), config, '--strict-source');
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /did not run|config not found/);
  assert.equal(run('Led a team of 4 engineers.', config, true).configMissing, false);
});

test('CLI: --strict-source refuses HTML that does not name the policy, so a later render cannot loosen it (#6792)', () => {
  const target = doc('Led a team of 4 engineers.', '');
  assert.equal(cli(target, cfg({})).status, 0);
  const strict = cli(target, cfg({}), '--strict-source');
  assert.equal(strict.status, 1);
  assert.match(strict.out, /"strict_source": true/);
});

test('--strict-source honours hidden and ask-first entries in article-digest.md, and never reads it as evidence (#6792)', () => {
  const root = mkdtempSync(join(dir, 'digest-'));
  const cv = join(root, 'cv.md');
  writeFileSync(cv, '# CV\n\n## Experience\n\n### Acme\n\n- Built Project Falcon for billing.\n');
  const digest = (marker) => writeFileSync(join(root, 'article-digest.md'), `# Digest\n\n## Project Falcon\n${marker}\n\n- Built Project Falcon for billing and cut latency by 30%.\n`);
  const go = (text, allowAsk) => verifyFacts(text, { sourcePaths: [cv], configPath: cfg({}), strictSource: true, allowAsk });
  const text = '<ul><li>Built Project Falcon for billing.</li></ul>';
  digest('<!-- visibility: hidden -->');
  assert.deepEqual(go(text).unsupportedFacts.map((c) => c.kind), ['hidden']);
  assert.throws(() => go(text, ['project-falcon']), /names a hidden entry/);
  digest('<!-- visibility: ask -->');
  assert.deepEqual(go(text).unsupportedFacts.map((c) => c.kind), ['ask-first']);
  assert.notEqual(go(text, ['project-falcon']).verdict, 'block');
  // A digest that is itself a source is read once, however its path is spelt.
  const spelt = verifyFacts(text, { sourcePaths: [cv, `${root}/./article-digest.md`], configPath: cfg({}), strictSource: true, allowAsk: ['project-falcon'] });
  assert.notEqual(spelt.verdict, 'block');
  // Approved or unmarked, a figure only the digest holds is still unsupported.
  const inflated = '<ul><li>Built Project Falcon for billing and cut latency by 30%.</li></ul>';
  assert.ok(go(inflated, ['project-falcon']).invented.length > 0);
  digest('');
  assert.ok(go(inflated).invented.length > 0);
  assert.notEqual(go(text).verdict, 'block');
  rmSync(join(root, 'article-digest.md'));
  assert.notEqual(go(text).verdict, 'block');
});

test('CLI: forbidden phrase blocks under --strict-source', () => {
  const config = cfg({ forbidden_phrases: ['rockstar'] });
  assert.equal(cli(doc('Led a team of 4 engineers, a rockstar.'), config, '--strict-source').status, 1);
});

process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

test('CLI: strict-source failure advice never points at ignored config allowances', () => {
  const target = doc('Led a team of 4 engineers and cut latency by 30%.');
  const config = cfg({ allow_metrics: ['30%'] });
  const strict = cli(target, config, '--strict-source').out;
  assert.doesNotMatch(strict, /allow_(metrics|facts|swaps)|config\/cv-facts\.json/);
  assert.match(strict, /Remove the unsupported claims or correct/);
  assert.match(cli(target, cfg({})).out, /A verified exception belongs in config\/cv-facts\.json/);
});

test('CLI: strict-source scope and drift advice names no allowance', () => {
  const src = join(dir, 'scope.md');
  writeFileSync(src, '# CV\n\n## Experience\n\n### Acme\n\n- Supported the Kafka migration for event streaming.\n- Used Kafka for event streaming.\n');
  const target = doc('<li>Led the Kafka migration for event streaming.</li><li>Led a Kafka rollout for event streaming.</li>');
  const config = cfg({});
  const out = (...extra) => { const r = spawnSync(process.execPath, [join(ROOT, 'verify-cv-facts.mjs'), target, '--source', src, '--config', config, ...extra], { encoding: 'utf-8' }); return `${r.stdout}${r.stderr}`; };
  assert.match(out(), /allow_facts|allow_swaps/);
  assert.doesNotMatch(out('--strict-source'), /allow_(metrics|facts|swaps)/);
});

test('CLI: strict-source scope advice names no allowance, and default still names allow_facts', () => {
  const src = join(dir, 'scope2.md');
  writeFileSync(src, '# CV\n\n## Experience\n\n### Acme\n\n- Contributed to the Kafka migration for event streaming.\n');
  const target = doc('<li>Led the Kafka migration for event streaming.</li>');
  const config = cfg({});
  const out = (...extra) => { const r = spawnSync(process.execPath, [join(ROOT, 'verify-cv-facts.mjs'), target, '--source', src, '--config', config, ...extra], { encoding: 'utf-8' }); return `${r.stdout}${r.stderr}`; };
  assert.match(out(), /weaker verb than the CV\. If the CV is right, add ".*" to allow_facts/);
  const strict = out('--strict-source');
  assert.match(strict, /scope: /);
  assert.match(strict, /weaker verb than the CV\. Use the source's verb/);
  assert.doesNotMatch(strict, /allow_(metrics|facts|swaps)|config\/cv-facts\.json/);
});

test('strict-source coverage message names no allowance, and default still names allow_metrics (#6792)', () => {
  // Finnish: cv-lexicons.mjs has no nouns for it, so no count is read.
  const line = 'Hoidin 30 potilasta ja koordinoin 12 vuoroa.';
  const strict = run(line, cfg({}), true);
  assert.ok(strict.coverage, 'expected a coverage gap');
  assert.doesNotMatch(strict.coverage.message, /allow_|cv-facts\.json/);
  assert.match(strict.coverage.message, /by hand/);
  assert.match(run(line, cfg({}), false).coverage.message, /allow_metrics/);
});
