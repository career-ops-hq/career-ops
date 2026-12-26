import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCli, verifyFacts } from '../verify-cv-facts.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cv-target-comments-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'cv.md');
  const configPath = join(root, 'cv-facts.json');
  writeFileSync(source, '# Fictional Candidate\n\n- Reduced latency by 20%.\n');
  writeFileSync(configPath, '{}');
  return { root, source, configPath };
}

function factCheck(t, targetIsHtml = true) {
  const { source, configPath } = fixture(t);
  return target => verifyFacts(target, { sourcePaths: [source], configPath, targetIsHtml });
}

const sourceBacked = '<p>Reduced latency by 20%.</p>';
const unsupportedMetric = '<p>Reduced build time by 77%.</p>';
const unsupportedEmployer = '<span class="job-company">Fictional Widgets</span>';
const metricAndEmployer = `${unsupportedMetric}\n${unsupportedEmployer}`;

test('comments in the generated HTML supply neither claims nor coverage warnings', t => {
  const check = factCheck(t);
  const html = `<!DOCTYPE html>
<!-- Hinweise für die Lebenslaufvorlage.
${metricAndEmployer}
-->
<html lang="en"><body>${sourceBacked}</body></html>`;
  const result = check(html);
  assert.equal(result.verdict, 'pass', JSON.stringify(result));
  assert.deepEqual(result.invented, []);
  assert.deepEqual(result.unsupportedFacts, []);
  assert.equal(result.coverage, null);
});

test('the same metric and employer in visible fields block the generated CV', t => {
  const result = factCheck(t)(`${sourceBacked}${metricAndEmployer}`);
  assert.equal(result.verdict, 'block');
  assert.deepEqual(result.invented, ['77%']);
  assert.ok(result.unsupportedFacts.some(({ kind, value }) =>
    kind === 'employer' && value === 'fictional widgets'));
});

test('masking a comment retains visible content on each side', t => {
  const result = factCheck(t)(`${unsupportedMetric}<!-- hidden <p>96%.</p> -->${unsupportedEmployer}`);
  assert.equal(result.verdict, 'block');
  assert.deepEqual(result.invented, ['77%']);
  assert.ok(result.unsupportedFacts.some(({ kind }) => kind === 'employer'));
});

test('a comment opener inside a quoted attribute cannot mask the visible metric', t => {
  const check = factCheck(t);
  for (const html of [
    '<p title="Literal > <!-- marker">Reduced latency by 77%.</p><!-- note -->',
    "<p title='Literal > <!-- marker'>Reduced latency by 77%.</p><!-- note -->",
    '<cv-entry.v1 title="Literal <!-- marker">Reduced latency by 77%.</cv-entry.v1>',
    '<cv-café title="Literal <!-- marker">Reduced latency by 77%.</cv-café>',
  ]) {
    const result = check(html);
    assert.equal(result.verdict, 'block', html);
    assert.deepEqual(result.invented, ['77%']);
  }
});

test('a comment opener in inline CSS or JavaScript cannot mask the visible metric', t => {
  const check = factCheck(t);
  for (const rawText of ['<style>p::before { content: "<!--"; }</style>', '<script>const marker = "<!--";</script>']) {
    const result = check(`${rawText}${unsupportedMetric}<!-- note -->`);
    assert.equal(result.verdict, 'block');
    assert.deepEqual(result.invented, ['77%']);
  }
});

test('literal openers in raw text, CDATA and recoverable markup retain visible claims', t => {
  const check = factCheck(t);
  for (const html of [
    `<iframe><!-- marker</iframe>${unsupportedMetric}`,
    `<svg><![CDATA[<!-- marker]]></svg>${unsupportedMetric}`,
    '<p data-marker=<!-- >Reduced latency by 77%.</p>',
    `</!invalid <!-- marker>${unsupportedMetric}`,
    `<textarea>Literal </textarea\u00a0><!-- marker</textarea>${unsupportedMetric}`,
    '<body><noscript><span title="</noscript><!-- marker">Reduced latency by 77%.</span></noscript></body>',
  ]) {
    const result = check(`<!DOCTYPE html>${html}<!-- note -->`);
    assert.equal(result.verdict, 'block', html);
    assert.deepEqual(result.invented, ['77%']);
  }
});

test('foreign-content tags cannot hide following visible claims', t => {
  const check = factCheck(t);
  for (const foreign of [
    '<svg><title><span title="</title><!-- marker">Title</span></title></svg>',
    '<svg><style><path label="</style><!-- marker"></path></style></svg>',
    '<math><textarea><mrow label="</textarea><!-- marker"></mrow></textarea></math>',
  ]) {
    const result = check(`<!DOCTYPE html>${foreign}${unsupportedMetric}`);
    assert.equal(result.verdict, 'block', foreign);
    assert.deepEqual(result.invented, ['77%']);
  }
  const simpleTitle = '<svg><title>Icon</title></svg>';
  assert.equal(check(`${simpleTitle}<!-- ${metricAndEmployer} -->${sourceBacked}`).verdict, 'pass');
});

test('a LaTeX command mentioned in a template comment cannot change how the HTML is read', t => {
  const check = factCheck(t);
  const comment = String.raw`<!-- A template mentioning \documentclass ${metricAndEmployer} -->`;
  assert.equal(check(`${comment}<!DOCTYPE html>${sourceBacked}`).verdict, 'pass');
  const result = check(`<!DOCTYPE html>${comment}${unsupportedMetric}`);
  assert.equal(result.verdict, 'block');
  assert.deepEqual(result.invented, ['77%']);
});

test('literal backticks in an HTML fragment leave its comment hidden', t => {
  const result = factCheck(t)(`<span>\`</span><!-- ${metricAndEmployer} --><span>\`</span>`);
  assert.equal(result.verdict, 'pass');
});

test('preserves visible HTML after a browser-recoverable comment ending', t => {
  const check = factCheck(t);
  for (const comment of ['<!-->', '<!--->', '<!-- hidden 96% --!>']) {
    const result = check(`<!DOCTYPE html>${comment}${unsupportedMetric}<!-- note -->`);
    assert.equal(result.verdict, 'block', comment);
    assert.deepEqual(result.invented, ['77%']);
  }
});

test('escaped HTML comments are still visible text', t => {
  const result = factCheck(t)('<p>&lt;!-- Reduced latency by 77%. --&gt;</p><!-- hidden 96% -->');
  assert.equal(result.verdict, 'block');
  assert.deepEqual(result.invented, ['77%']);
});

test('keeps visible claims in Markdown with HTML-looking snippets', t => {
  const check = factCheck(t, false);
  for (const visible of [
    '# Rendering notes\n\n- Used `<!--` as a marker.\n- Reduced latency by 77%.',
    '# Rendering notes\n\n```html\n<!--\n```\n\n- Reduced latency by 77%.',
    '<html>Example</html>\n\nDocumented the `<!--` marker.\n\nReduced latency by 77%.',
    '<https://example.test>\n\nDocumented the `<!--` marker.\n\nReduced latency by 77%.',
    '<span>CV</span> Documented the `<!--` marker. Reduced latency by 77%.',
    '    <span>`<!--` marker</span>\n\nReduced latency by 77%.',
    '# CV\n\n<div title="<!--">\nReduced latency by 77%.\n</div>',
    '<!DOCTYPE html>\n\nDocumented the `<!--` marker. Reduced latency by 77%.',
    '<span>Documented the `<!--` marker. Reduced latency by 77%. Documented the `-->` marker.</span>',
    '<span>Documented \\<!-- marker. Reduced latency by 77%. --></span>',
  ]) {
    const result = check(`${visible}\n\n<!-- note -->`);
    assert.equal(result.verdict, 'block', visible);
    assert.deepEqual(result.invented, ['77%']);
  }
});

test('keeps visible claims in LaTeX with a literal comment opener', t => {
  const result = factCheck(t, false)(String.raw`\documentclass{article}
\begin{document}
Documented the <!-- marker.
Reduced latency by 77\%.
\end{document}`);
  assert.equal(result.verdict, 'block');
  assert.deepEqual(result.invented, ['77%']);
});

test('the CLI distinguishes identical HTML and Markdown input by extension', t => {
  const { root, source, configPath } = fixture(t);
  const stdout = t.mock.method(console, 'log', () => {});
  const text = '<span>Documented the `<!--` marker. Reduced latency by 77%. Documented the `-->` marker.</span>';
  for (const [extension, verdict, status, invented] of [
    ['html', 'pass', 0, []],
    ['md', 'block', 1, ['77%']],
  ]) {
    const target = join(root, `generated.${extension}`);
    writeFileSync(target, text);
    assert.equal(runCli([target, '--source', source, '--config', configPath, '--json']), status);
    const report = JSON.parse(stdout.mock.calls.at(-1).arguments[0]);
    assert.equal(report.verdict, verdict);
    assert.deepEqual(report.invented, invented);
  }
});

test('comments inside a visible number or employer preserve the complete claim', t => {
  const { source, configPath } = fixture(t);
  writeFileSync(source, '- Reduced latency by 7%.\n- Worked at KnownCo.\n');
  const check = html => verifyFacts(html, { sourcePaths: [source], configPath, targetIsHtml: true });
  for (const comment of ['<!-- note -->', '<!-- 96% --><!-- another -->']) {
    const result = check(`<p>Reduced latency by 7${comment}7%.</p>`);
    assert.equal(result.verdict, 'block');
    assert.deepEqual(result.invented, ['77%']);
    assert.equal(check(`<span class="job-company">Know${comment}nCo</span>`).verdict, 'pass');
  }
});

test('browser-recovered attributes and declarations retain the visible claim', t => {
  const check = factCheck(t);
  for (const html of [
    '<p title=unquoted">Example</p><p title="> <!-- marker">Reduced latency by 77%.</p>',
    '<![CDATA[x> <p title="]]><!-- marker">Reduced latency by 77%.</p><!-- note -->',
  ]) {
    const result = check(html);
    assert.deepEqual(result.invented, ['77%'], html);
    assert.equal(result.verdict, 'block');
  }
  assert.equal(check(`<svg><![cdata[<!-- bogus></svg><!-- ${unsupportedMetric} -->${sourceBacked}`).verdict, 'pass');
});

test('removing comments cannot manufacture markup, an entity or a LaTeX document', t => {
  const check = factCheck(t);
  for (const html of [
    '<p><<!-- note -->script>Reduced latency by 77%</script></p>',
    String.raw`<p>Documented \docu<!-- note -->mentclass and reduced latency by 77%.</p>`,
    String.raw`<p>Documented \begin{docu<!-- note -->ment} and reduced latency by 77%.</p>`,
  ]) {
    assert.deepEqual(check(html).invented, ['77%'], html);
  }
  assert.equal(check('<p>Documented &<!-- note -->#55;7%.</p>').invented.includes('77%'), false);
});

test('a comment after a literal backslash cannot turn a visible metric into a TeX option', t => {
  const check = factCheck(t);
  for (const html of [
    String.raw`<p>Cut latency \<!-- note -->x[77%] in prod</p>`,
    String.raw`<p>Cut latency \x<!-- note -->[77%] in prod</p>`,
    String.raw`<p>Cut latency \<!-- note -->x&#91;77%] in prod</p>`,
    String.raw`<p>Cut latency \<!-- note -->&#120;[77%] in prod</p>`,
    String.raw`<p>Cut latency \&#120;<!-- note -->[77%] in prod</p>`,
    String.raw`<p>Cut latency \&#x78;*<!-- note -->[77%] in prod</p>`,
  ]) {
    const result = check(html);
    assert.deepEqual(result.invented, ['77%'], html);
    assert.equal(result.verdict, 'block');
  }
});

test('a comment after a starred TeX command keeps the visible percentage', t => {
  const result = factCheck(t)(String.raw`<p>Cut latency \x*<!-- note -->[77%] in prod</p>`);
  assert.deepEqual(result.invented, ['77%']);
  assert.equal(result.verdict, 'block');
});

test('escaped percentages survive comment removal and numeric entity decoding', async t => {
  const check = factCheck(t);
  for (const metric of [String.raw`77\<!-- note -->%`, '77&#92;%', '77&#x5c;%', String.raw`77\%`]) {
    await t.test(metric, () => {
      const result = check(`<p>Cut latency by ${metric} in prod</p>`);
      assert.deepEqual(result.invented, ['77%']);
      assert.equal(result.verdict, 'block');
    });
  }
});

test('a command split by a comment still leaves a following number detectable', t => {
  const check = factCheck(t);
  for (const html of [
    String.raw`<p>Cut latency \foo<!-- note -->77% in prod</p>`,
    String.raw`<p>Cut latency \<!-- note -->foo77% in prod</p>`,
  ]) {
    assert.deepEqual(check(html).invented, ['77%'], html);
  }
});
