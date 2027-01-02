import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLatexFactGate } from '../generate-latex.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'generator-regression-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'cv-facts.json'), '{}');
  writeFileSync(join(root, 'cv.md'), 'Managed 4 engineers.\n\n## Projects\n### Pantry Jar\n<!-- visibility: ask -->\n- Tracks 3 sensors\n### Hidden Project\n<!-- visibility: hidden -->\n- Private work\n');
  return root;
}
const doc = (defs, body) => String.raw`\documentclass{article}` + '\n' + defs + '\n' + String.raw`\begin{document}` + body + String.raw`\end{document}`;

test('reachable macro facts are checked, including arguments and nested macros', async t => {
  const root = fixture(t);
  for (const [defs, body] of [
    [String.raw`\newcommand{\candidate}{Managed 99 engineers.}`, String.raw`\candidate`],
    [String.raw`\newcommand{\candidate}[1]{Managed #1 engineers.}`, String.raw`\candidate{99}`],
    [String.raw`\newcommand{\number}{99}\newcommand{\candidate}{Managed \number\ engineers.}`, String.raw`\candidate`],
    [String.raw`\newcommand{\candidate}[1][99]{Managed #1 engineers.}`, String.raw`\candidate`],
    [String.raw`\def\candidate#1{Managed #1 engineers.}`, String.raw`\candidate{99}`],
    [String.raw`\NewDocumentCommand{\candidate}{m}{Managed #1 engineers.}`, String.raw`\candidate{99}`],
  ]) {
    const result = await runLatexFactGate(doc(defs, body), { root });
    assert.equal(result.verdict, 'block', JSON.stringify(result));
    assert.match(result.reason, /99 engineers/);
  }
  for (const [defs, body] of [
    [String.raw`\newcommand{\unused}{Managed 99 engineers.}`, 'Managed 4 engineers.'],
    [String.raw`\newcommand{\candidate}[1]{Managed #1 engineers.}`, String.raw`\candidate{4}`],
    [String.raw`\newcommand{\candidate}[1][99]{Managed #1 engineers.}`, String.raw`\candidate[4]`],
  ]) assert.equal((await runLatexFactGate(doc(defs, body), { root })).verdict, 'pass');
});

test('expanded template headings retain employer and institution claims', async t => {
  const root = fixture(t);
  writeFileSync(join(root, 'cv.md'), '## Experience\n### Acme Corp\nEngineer\n## Education\n### State University\nBachelor of Science\n');
  const heading = String.raw`\newcommand{\resumeSubheading}[4]{\textbf{#1} #2 \textit{#3} #4}`;
  for (const organization of ['Initech', 'Invented University']) {
    for (const argument of [organization, String.raw`\organization`]) {
      const defs = heading + `\\newcommand{\\organization}{${organization}}`;
      const result = await runLatexFactGate(doc(defs, `\\resumeSubheading{${argument}}{}{Engineer}{Remote}`), { root });
      assert.equal(result.verdict, 'block', JSON.stringify(result));
      assert.match(result.reason, new RegExp(organization, 'i'));
    }
  }
  assert.equal((await runLatexFactGate(doc(heading, String.raw`\resumeSubheading{Acme Corp}{}{Engineer}{Remote}`), { root })).verdict, 'pass');
});

test('unverifiable recursive and unsupported reachable macros fail closed', async t => {
  const root = fixture(t);
  for (const defs of [String.raw`\newcommand{\candidate}{\candidate}`, String.raw`\def\candidate#1,{Managed #1 engineers.}`, String.raw`\let\candidate\unknown`]) {
    const result = await runLatexFactGate(doc(defs, String.raw`\candidate{99}`), { root });
    assert.equal(result.verdict, 'block');
    assert.match(result.reason, /cannot verify LaTeX macro/i);
  }
});

test('unavailable definitions and document hooks cannot silently hide claims', async t => {
  const root = fixture(t);
  for (const [defs, body] of [
    [String.raw`{\newcommand{\candidate}{Managed 99 engineers.}}`, String.raw`\candidate`],
    [String.raw`\AtBeginDocument{Managed 99 engineers.}`, 'Managed 4 engineers.'],
    [String.raw`\edef\candidate{Managed 99 engineers.}`, String.raw`\candidate`],
    [String.raw`\def\candidate{Managed 4 engineers.}\def\setup{\def\candidate{Managed 99 engineers.}}\setup`, String.raw`\candidate`],
    [String.raw`\def\candidate{Managed 4 engineers.}{\gdef\candidate{Managed 99 engineers.}}`, String.raw`\candidate`],
  ]) {
    const result = await runLatexFactGate(doc(defs, body), { root });
    assert.equal(result.verdict, 'block');
    assert.match(result.reason, /cannot verify LaTeX macro/i);
  }
});

test('review regressions preserve claims across expansion and TeX scopes', async t => {
  const root = fixture(t);
  for (const [defs, body] of [
    [String.raw`\newcommand{\unused}{\iffalse}`, 'Managed 99 engineers.'],
    [String.raw`\providecommand{\textbf}[1]{Managed 4 engineers.}`, String.raw`\textbf{Managed 99 engineers.}`],
    ['', String.raw`\def\claim{Managed 99 engineers.}\begin{center}\def\claim{Managed 4 engineers.}\end{center}\claim`],
    ['', String.raw`\def\claim{Managed 99 engineers.}\begingroup\def\claim{Managed 4 engineers.}\endgroup\claim`],
    ['', String.raw`\def\claim{Managed 99 engineers.}\bgroup\def\claim{Managed 4 engineers.}\egroup\claim`],
    [String.raw`\newcommand{\identity}[1]{#1}\newcommand{\printclaim}[1]{\identity#1}`, String.raw`\printclaim{Hidden Project}`],
    [String.raw`\newcommand{\claim}[1]{Managed #1 engineers.}\newcommand{\emit}{\claim}`, String.raw`\emit{99}`],
    ['', String.raw`\textbf{Managed 99 engineers.}\vspace{0pt}\section{Personal Projects}`],
  ]) {
    const result = await runLatexFactGate(doc(defs, body), { root });
    assert.equal(result.verdict, 'block', JSON.stringify({ defs, body, result }));
  }
  const aliases = String.raw`\newcommand{\claim}[1]{Managed #1 engineers.}\newcommand{\emit}{\claim}`;
  assert.equal((await runLatexFactGate(doc(aliases, String.raw`\emit{4}\emit{4}`), { root })).verdict, 'pass');
  const layout = String.raw`\newcommand{\resumeItemListEnd}{\end{itemize}\vspace{0pt}}`;
  assert.equal((await runLatexFactGate(doc(layout, String.raw`\begin{itemize}\item Managed 4 engineers.\resumeItemListEnd\section{Personal Projects}`), { root })).verdict, 'pass');
});

test('nested heading formatting cannot hide an invented employer', async t => {
  const root = fixture(t);
  writeFileSync(join(root, 'cv.md'), '## Experience\n### Acme Corp\nEngineer\n');
  const heading = String.raw`\newcommand{\resumeSubheading}[4]{\textbf{#1} #2 #3 #4}`;
  const result = await runLatexFactGate(doc(heading, String.raw`\resumeSubheading{\textbf{\textit{Initech}}}{}{Engineer}{Remote}`), { root });
  assert.equal(result.verdict, 'block');
  assert.match(result.reason, /Initech/i);
});

test('expanded resumeItem retains bullet drift protection', async t => {
  const root = fixture(t);
  writeFileSync(join(root, 'cv.md'), '- Used Kafka for event ingestion in the billing service\n');
  const defs = String.raw`\newcommand{\resumeItem}[1]{\textbf{#1}}`;
  const result = await runLatexFactGate(doc(defs, String.raw`\resumeItem{Led a Kafka migration for the billing service}`), { root });
  assert.equal(result.verdict, 'block');
  assert.match(result.reason, /drift=/);
});

test('ProvideDocumentCommand preserves an existing factual claim', async t => {
  const root = fixture(t);
  const defs = String.raw`\NewDocumentCommand{\candidate}{}{Managed 99 engineers.}\ProvideDocumentCommand{\candidate}{}{Managed 4 engineers.}`;
  const result = await runLatexFactGate(doc(defs, String.raw`\candidate`), { root });
  assert.equal(result.verdict, 'block');
  assert.match(result.reason, /99 engineers/);
});

test('empty replacements cannot repeatedly scan a large unread suffix', async t => {
  const root = fixture(t);
  const result = await runLatexFactGate(doc(String.raw`\newcommand{\emptyclaim}{}`, String.raw`\emptyclaim `.repeat(600) + 'Plain text. '.repeat(1000)), { root });
  assert.equal(result.verdict, 'block');
  assert.match(result.reason, /scanner work exceeds the fact-check limit/);
});

test('expansion limits stop a growing macro tree before checking incomplete text', async t => {
  const root = fixture(t);
  const names = Array.from({ length: 22 }, (_, i) => 'macro' + String.fromCharCode(65 + i));
  const defs = names.map((name, i) => `\\newcommand{\\${name}}{${i ? `\\${names[i - 1]}\\${names[i - 1]}` : 'Managed 4 engineers. '}}`).join('\n');
  const result = await runLatexFactGate(doc(defs, `\\${names.at(-1)}`), { root });
  assert.equal(result.verdict, 'block');
  assert.match(result.reason, /expansion|fact-check limit/i);
});

