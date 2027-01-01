// The builder writes a certification's or an award's title, issuer and year as
// neighbouring spans. Read as one line, "Data Science Using Python" and
// "Example Institute" became the tool "python example institute", and a
// truthful CV was blocked over a name that neither field contains.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { factClaims, verifyFacts } from '../verify-cv-facts.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'cv-cert-issuer-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));
const BUILDER = fileURLToPath(new URL('../build-cv-html.mjs', import.meta.url));

/** Render the sections with the standard template, away from the developer's own data. */
function build(sections) {
  const input = join(tmp, 'input.json');
  const output = join(tmp, 'cv.html');
  writeFileSync(input, JSON.stringify({ candidate: { name: 'Jordan Avery' }, ...sections }));
  const run = spawnSync(process.execPath, [BUILDER, input, output], {
    encoding: 'utf8',
    env: { ...process.env, CAREER_OPS_ROOT: tmp, CAREER_OPS_PROFILE: join(tmp, 'absent.yml') },
  });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  return readFileSync(output, 'utf8');
}

function verify(html, cv) {
  const source = join(tmp, 'cv.md');
  writeFileSync(source, cv);
  return verifyFacts(html, { sourcePaths: [source], configPath: join(tmp, 'absent.json') });
}

const CV = '## Certifications\n- Data Science Using Python — Example Institute (Online), 2024\n';
const cert = { title: 'Data Science Using Python', org: 'Example Institute (Online)' };

for (const [name, entry] of [
  ['an issuer', cert],
  ['an issuer and a linked title', { ...cert, url: 'https://verify.example/1' }],
  ['a year and no issuer', { title: cert.title, year: '2024' }],
  ['neither', { title: cert.title }],
]) test(`a source-backed certification with ${name} passes`, () => {
  const result = verify(build({ certifications: [entry] }), CV);
  assert.deepEqual(result.unsupportedFacts, []);
  assert.equal(result.verdict, 'pass');
});

test('a source-backed award passes', () => {
  const html = build({ awards: [{ title: 'Best App Built With Python', org: 'Example Institute' }] });
  const result = verify(html, '## Awards\n- Best App Built With Python — Example Institute\n');
  assert.deepEqual(result.unsupportedFacts, []);
});

test('a job title inside a certification ends where its title does', () => {
  const html = build({ certifications: [{ title: 'Worked as Scrum Master', org: 'Example Institute' }] });
  const result = verify(html, '## Certifications\n- Worked as Scrum Master — Example Institute\n');
  assert.deepEqual(result.unsupportedFacts, []);
});

test('neighbouring certifications are read apart', () => {
  const html = build({ certifications: [cert, { title: 'Cloud Basics', org: 'Example Academy' }] });
  assert.deepEqual(factClaims(html).filter(claim => claim.kind === 'tool'), [{ kind: 'tool', value: 'python' }]);
});

test('a tool the source never names still blocks, by its own name', () => {
  const result = verify(build({ certifications: [{ ...cert, title: 'Data Science Using Kafka' }] }), CV);
  assert.equal(result.verdict, 'block');
  assert.ok(result.unsupportedFacts.some(fact => fact.kind === 'certification'));
  assert.ok(result.unsupportedFacts.some(fact => fact.kind === 'tool' && fact.value === 'kafka'));
});

test('formatting inside a title does not split the name', () => {
  const html = build({ certifications: [cert] }).replace('Using Python', 'Using <em>Node</em>.js and <b>Kafka</b>');
  const tools = factClaims(html).filter(claim => claim.kind === 'tool').map(claim => claim.value);
  assert.ok(tools.includes('kafka'), tools.join(', '));
  assert.ok(!tools.some(tool => tool.includes('institute')), tools.join(', '));
});

test('ordinary prose is still read across inline tags', () => {
  const html = '<ul><li>Built with <strong>Python</strong> <span>and Kafka</span></li></ul>';
  const result = verify(html, '- Built with Python\n');
  assert.ok(result.unsupportedFacts.some(fact => fact.kind === 'tool' && fact.value === 'kafka'));
});

for (const [kind, html] of [
  ['tool', '<p>Built with <span class="cert-org">Kafka</span>.</p>'],
  ['employer', '<p>Worked at <span class="cert-org">Initech</span>.</p>'],
  ['title', '<p>Worked as <span class="award-org">Principal Architect</span>.</p>'],
]) test(`an issuer field away from its title hides no ${kind}`, () => {
  const result = verify(html, CV);
  assert.equal(result.verdict, 'block');
  assert.ok(result.unsupportedFacts.some(fact => fact.kind === kind), JSON.stringify(result.unsupportedFacts));
});
