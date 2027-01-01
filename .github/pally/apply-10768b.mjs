import { readFileSync, writeFileSync } from 'node:fs';

const B = String.fromCharCode(92);
const Q = String.fromCharCode(34);
const NL = String.fromCharCode(10);
const fix = (s) => s.split('~b~').join(B).split('~q~').join(Q);

function replaceUnique(text, name, from, to) {
  const at = text.indexOf(from);
  if (at < 0) throw new Error(name + ': anchor not found');
  if (text.indexOf(from, at + 1) >= 0) throw new Error(name + ': anchor not unique');
  return text.slice(0, at) + to + text.slice(at + from.length);
}

let tracker = readFileSync('merge-tracker.mjs', 'utf8');
tracker = replaceUnique(tracker, 'postingNoteUrl',
  fix(` * @param {string} notes
 * @returns {string} The URL, or '' when there is no clause.
 */
function postingNoteUrl(notes) {
  const m = String(notes ?? ~q~~q~).match(/(?:^|[;~b~s])Posting:~b~s*(https?:~b~/~b~/[^~b~s;|]+?)(?=~b~.?(?:[~b~s;|]|$))/);
  return m ? m[1] : ~q~~q~;
}`),
  fix(` * Notes clauses are joined with a semicolon and a space, so a semicolon
 * inside the URL itself (.../vacancy;id=10740) is part of the URL; only
 * whitespace (or the cell pipe) ends it.
 *
 * @param {string} notes
 * @returns {string} The URL, or '' when there is no clause.
 */
function postingNoteUrl(notes) {
  const m = String(notes ?? ~q~~q~).match(/(?:^|[;~b~s])Posting:~b~s*(https?:~b~/~b~/[^~b~s|]+?)(?=~b~.?(?:~b~s|;~b~s|~b~||$))/);
  return m ? m[1] : ~q~~q~;
}`));

tracker = replaceUnique(tracker, 'pass-0.6-loader',
  fix(`      if (!csvImport && !duplicate && additionJdRef) {
        duplicate = existingApps.find(app =>
          jdReferenceNote(app.notes) === additionJdRef
          && !urlDiffers(app) && !declaredEmployerConflict(app, addition));
        if (duplicate) { dupReason = 'jd-ref'; reportNumMatched = true; }
      }`),
  fix(`      if (!csvImport && !duplicate && additionJdRef) {
        const jdRefRows = existingApps.filter(app => jdReferenceNote(app.notes) === additionJdRef);
        // Load the ATS identity parsers for a cross-company JD match before the
        // conflict guard reads declared employer metadata, as Pass 0 does for a
        // URL match: the general loader only looks at same-company or shared-
        // report rows, so this tier could otherwise never see a conflict.
        if (!resolvePostingApi && jdRefRows.some(app => declaredEmployerUrl(app))) {
          await loadAtsIdentityParsers();
        }
        duplicate = jdRefRows.find(app =>
          !urlDiffers(app) && !declaredEmployerConflict(app, addition));
        if (duplicate) { dupReason = 'jd-ref'; reportNumMatched = true; }
      }`));
writeFileSync('merge-tracker.mjs', tracker);

const webTestPath = 'web/tests/lib/dealbreaker-skip-row.test.mjs';
let webTest = readFileSync(webTestPath, 'utf8');
webTest = replaceUnique(webTest, 'postingNote helper',
  fix(`// The posting URL a tracker without a URL column keeps in the row's Notes.
const postingNote = (row) => /(?:^|[;~b~s])Posting:~b~s*(https?:~b~/~b~/[^~b~s;|]+?)(?=~b~.?(?:[~b~s;|]|$))/.exec(row)?.[1] ?? null;`),
  fix(`// The posting URL a tracker without a URL column keeps in the row's Notes.
// A semicolon only ends the clause when a space follows it, so a URL that
// carries a semicolon (.../vacancy;id=10740) reads back whole.
const postingNote = (row) => /(?:^|[;~b~s])Posting:~b~s*(https?:~b~/~b~/[^~b~s|]+?)(?=~b~.?(?:~b~s|;~b~s|~b~||$))/.exec(row)?.[1] ?? null;`));

const urlTest = fix(`test('a semicolon-bearing posting URL round-trips through Notes and keeps its own row', async () => {
  const URL_SEMI = 'https://jobs.example.test/vacancy;id=10740';
  const URL_PLAIN = 'https://jobs.example.test/vacancy';
  const dir = workspace(HEADER_NINE);
  try {
    await withRoot(dir, async () => {
      const stopped = await persistDealbreakerSkip({
        spawnFn: spawn, execPath: process.execPath, root: dir, coreRoot: ROOT,
        url: URL_SEMI, today: '2027-01-01', company: 'Fabrikam', role: 'Product Designer',
        rule: 'No fully on-site roles', jdLine: 'This role is on site five days a week.',
      });
      assert.equal(stopped.ok, true, stopped.error);
      let rows = trackerRows(dir);
      assert.equal(rows.length, 1, 'one SKIP row is in the tracker');
      assert.equal(postingNote(rows[0]), URL_SEMI, 'the semicolon-bearing URL round-trips through Notes');

      // A different posting whose URL is the truncated prefix stays its own row
      // even when the company differs: the SKIP row keys on the full URL.
      const other = await persistEvaluation({
        spawnFn: spawn, execPath: process.execPath, root: dir, coreRoot: ROOT,
        markdown: evaluationMarkdown('Contoso', 'Product Designer'), url: URL_PLAIN, today: '2027-01-02',
      });
      assert.equal(other.ok, true, other.error);
      rows = trackerRows(dir);
      assert.equal(rows.length, 2, 'the semicolon-bearing row is not overwritten by its truncated prefix');
      assert.ok(rows.some((row) => row.includes('Fabrikam') && row.includes('Dealbreaker:')), rows.join('~b~n'));
      assert.ok(rows.some((row) => row.includes('Contoso') && row.includes('4.2/5')), rows.join('~b~n'));

      // Evaluating the full semicolon URL still finds the SKIP row by that exact
      // key, even when the new evaluation names the company differently.
      const saved = await persistEvaluation({
        spawnFn: spawn, execPath: process.execPath, root: dir, coreRoot: ROOT,
        markdown: evaluationMarkdown('Fabrikam Labs', 'Senior Product Designer'), url: URL_SEMI, today: '2027-01-03',
      });
      assert.equal(saved.ok, true, saved.error);
      rows = trackerRows(dir);
      assert.equal(rows.length, 2, 'evaluating the full URL updates the SKIP row and adds no row');
      const skipped = rows.find((row) => row.includes('Dealbreaker:'));
      assert.ok(skipped, 'the SKIP row is still there');
      assert.match(skipped, /~b~| Fabrikam Labs ~b~| Senior Product Designer ~b~| 4~b~.2~b~/5 ~b~| SKIP ~b~|/);
      assert.ok(skipped.includes('[' + saved.num + '](../reports/' + saved.reportFile + ')'), skipped);
      assert.ok(skipped.includes('Dealbreaker:'), 'the original SKIP reason stays in the notes');
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});`);
webTest = webTest.trimEnd() + NL + NL + urlTest + NL;
writeFileSync(webTestPath, webTest);

const jdTest = fix(`test('a shared pasted-JD reference does not merge two different employer postings', (t) => {
  const env = scratch(t, []);
  const ASHBY_A = 'https://jobs.ashbyhq.com/fixturelabs/11111111-1111-4111-8111-111111111111';
  const ASHBY_B = 'https://jobs.ashbyhq.com/fixturelabs/22222222-2222-4222-8222-222222222222';
  const AGGREGATOR = 'https://himalayas.app/companies/fixturelabs/jobs/senior-platform-engineer';
  writeFileSync(join(env.base, 'reports', '1-fixture-labs-2026-11-20.md'),
    '# Evaluation: Fixture Labs~b~n~b~n**Score:** 3.6/5 | **URL:** ' + AGGREGATOR + ' | **PDF:** not generated~b~n'
    + '**Official employer posting:** ' + ASHBY_A + '~b~n~b~n## A. Summary~b~nA fictional evaluation.~b~n');
  writeFileSync(env.tracker, ['# Applications Tracker', '', HEADER, SEP,
    '| 1 | 2026-11-20 | Fixture Labs | ' + ROLE + ' | 3.6/5 | Applied | ❌ | [1](reports/1-fixture-labs-2026-11-20.md) | Applied 2026-11-20; JD: ' + REF_A + ' | ' + AGGREGATOR + ' |', ''].join('~b~n'));
  writeFileSync(join(env.base, 'reports', '2-other-labs-2026-11-21.md'),
    '# Evaluation: Other Labs~b~n~b~n**Score:** 4.2/5 | **URL:** ' + ASHBY_B + ' | **PDF:** not generated~b~n~b~n## A. Summary~b~nA fictional evaluation.~b~n');
  writeFileSync(join(env.additions, '2-other-labs.tsv'),
    ['2', '2026-11-21', 'Other Labs', ROLE, 'Evaluated', '4.2/5', '❌', '[2](reports/2-other-labs-2026-11-21.md)', '; JD: ' + REF_A, ASHBY_B].join('~b~t'));
  const childEnv = {
    ...process.env,
    CAREER_OPS_ROOT: env.base,
    CAREER_OPS_TRACKER: env.tracker,
    CAREER_OPS_ADDITIONS: env.additions,
    CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(env.additions),
  };
  delete childEnv.CAREER_OPS_DATA_DIR;
  delete childEnv.CAREER_OPS_CODE_ROOT;
  execFileSync(process.execPath, [MERGE, '--allow-headerless'], { encoding: 'utf-8', env: childEnv });
  const rows = readFileSync(env.tracker, 'utf-8').split('~b~n')
    .filter((l) => l.startsWith('|') && !/^~b~|[~b~s|:-]+~b~|~b~s*$/.test(l) && !/^~b~|~b~s*#~b~s*~b~|/.test(l));
  assert.equal(rows.length, 2, rows.join('~b~n'));
  assert.ok(rows.some((r) => r.includes('Fixture Labs') && r.includes('Applied') && r.includes('3.6/5')), 'the original Applied row is untouched');
  assert.ok(rows.some((r) => r.includes('Other Labs') && r.includes('4.2/5')), 'the different employer posting gets its own row');
});`);
const jdTestPath = 'tests/merge-tracker-local-jd.test.mjs';
const jdTestFile = readFileSync(jdTestPath, 'utf8');
writeFileSync(jdTestPath, jdTestFile.trimEnd() + NL + NL + jdTest + NL);
console.log('applied 5 edits');
