// tests/scan-hn-keywords-type.test.mjs — an hn_hiring.keywords value that is
// neither a list nor a bare string is a named configuration error, not a
// silent match-everything run.
//
// `hn_hiring.keywords: 5` (a YAML number, boolean or map) is truthy, so
// loadKeywords returned it as-is. buildTitleFilter reads only a list and
// drops anything else, so the scanner's only positive filter disappeared and
// every HN post matched — the same failure the scalar-string case had, one
// YAML shape over.
//
// Runs the real scan-hn.mjs in keyword (no-AI) mode with the HN provider's
// fetch replaced by fixtures; any real network request fails the run.
import { pass, fail, rmSync, ROOT, NODE } from './helpers.mjs';
import assert from 'node:assert';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const POSTS = [
  { title: 'Acme | Platform Engineer | Remote', url: 'https://news.ycombinator.com/item?id=900001', company: 'Acme', location: 'Remote' },
];

/** Run scan-hn with `keywordsYaml` under hn_hiring; return the spawn result. */
function scan(keywordsYaml) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-hn-kwtype-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n## Pendientes\n');
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, `hn_hiring:\n  keywords: ${keywordsYaml}\n`);
    writeFileSync(join(dir, 'posts.json'), JSON.stringify(POSTS));
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, [
      "import { readFileSync } from 'node:fs';",
      `import provider from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', 'hackernews.mjs')).href)};`,
      "const posts = JSON.parse(readFileSync(new URL('./posts.json', import.meta.url), 'utf-8'));",
      'provider.fetch = async () => posts;',
      "globalThis.fetch = async () => { throw new Error('Unexpected network request'); };",
      '',
    ].join('\n'));
    const { GEMINI_API_KEY: _key, ...env } = process.env;
    return spawnSync(NODE, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan-hn.mjs')], {
      cwd: dir, encoding: 'utf-8', timeout: 30000,
      env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: portals },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\nscan-hn — a non-list, non-string hn_hiring.keywords is a configuration error');

ok('`keywords: 5` exits 1 naming hn_hiring.keywords', () => {
  // THE BUG: exit 0 with every post matched — the number was returned as the
  // keyword list and buildTitleFilter dropped it.
  const r = scan('5');
  assert.strictEqual(r.status, 1, `expected exit 1, got ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /hn_hiring\.keywords/, `stderr should name the key: ${r.stderr}`);
});

ok('`keywords: true` exits 1 naming hn_hiring.keywords', () => {
  const r = scan('true');
  assert.strictEqual(r.status, 1, `expected exit 1, got ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /hn_hiring\.keywords/, `stderr should name the key: ${r.stderr}`);
});
