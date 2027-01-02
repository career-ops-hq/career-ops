import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyPatches, buildManifest } from '../lib/latex-content.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('multi-line unbraced items extract and patch cleanly without leaving trailing lines', () => {
  const tex = [
    '\\documentclass[11pt]{article}',
    '\\usepackage{tabularx}',
    '\\begin{document}',
    '\\begin{itemize}',
    '  \\item Designed and built a billing pipeline handling',
    '    50k events/sec across three regions.',
    '  \\item Reduced p99 latency by 40\\% using',
    '    Redis caching and',
    '    query tuning.',
    '\\end{itemize}',
    '\\end{document}',
    '',
  ].join('\r\n');

  const { slots } = buildManifest('cv.tex', tex);
  assert.deepEqual(slots.map(({ text }) => text), [
    'Designed and built a billing pipeline handling\r\n    50k events/sec across three regions.',
    'Reduced p99 latency by 40\\% using\r\n    Redis caching and\r\n    query tuning.',
  ]);
  assert.equal(
    applyPatches(tex, slots.map(({ id, text }) => ({ id, text })), slots, { escape: false }),
    tex,
  );

  const patched = applyPatches(tex, [
    { id: 'item-0', text: 'Led billing platform architecture at scale.' },
  ], slots);
  assert.equal(patched, [
    '\\documentclass[11pt]{article}',
    '\\usepackage{tabularx}',
    '\\begin{document}',
    '\\begin{itemize}',
    '  \\item Led billing platform architecture at scale.',
    '  \\item Reduced p99 latency by 40\\% using',
    '    Redis caching and',
    '    query tuning.',
    '\\end{itemize}',
    '\\end{document}',
    '',
  ].join('\r\n'));
});

test('multi-line items preserve leading, trailing, and inter-item comments', () => {
  const tex = String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item % lead bullet
    Built internal tools
    for platform teams  % keep inline note
  % comment between items
  \item Shipped v2 API
  % comment before end
\end{itemize}
\end{document}`;

  const { slots } = buildManifest('cv.tex', tex);
  assert.deepEqual(slots.map(({ text }) => text), [
    'Built internal tools\n    for platform teams',
    'Shipped v2 API',
  ]);
  const patched = applyPatches(tex, [
    { id: 'item-0', text: 'Maintained internal platform tools' },
    { id: 'item-1', text: 'Launched v2 API' },
  ], slots);
  assert.equal(patched, String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item % lead bullet
    Maintained internal platform tools  % keep inline note
  % comment between items
  \item Launched v2 API
  % comment before end
\end{itemize}
\end{document}`);
});

test('leading braced formatting group includes the rest of the item while whole-item braces stay intact', () => {
  const tex = String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item {\bfseries Leadership:} Mentored five engineers
    across two teams.
  \item {Maintained quarterly
    reliability reports}  % keep note
\end{itemize}
\end{document}`;

  const { slots } = buildManifest('cv.tex', tex);
  assert.deepEqual(slots.map(({ text }) => text), [
    '{\\bfseries Leadership:} Mentored five engineers\n    across two teams.',
    'Maintained quarterly\n    reliability reports',
  ]);
  const patched = applyPatches(tex, [
    { id: 'item-0', text: 'Mentored five platform engineers.' },
    { id: 'item-1', text: 'Owned reliability reporting.' },
  ], slots);
  assert.equal(patched, String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item Mentored five platform engineers.
  \item {Owned reliability reporting.}  % keep note
\end{itemize}
\end{document}`);
});

test('enclosing brace groups, inline braced environments, and adjacent \\item groups stay balanced', () => {
  const tex = String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \small{\item{Built internal tools}}
  \small{\item Built distributed
    services}
  {\small \item First
    line
    \item Second
    line}
  \small{\item}
  \item{\bfseries Lead:} Mentored
    five engineers.
  \item Built {\small\begin{tabular}{ll}a&b\end{tabular}} widget
  \item[] Empty label
    wrapped line
\end{itemize}
\end{document}`;

  const { slots } = buildManifest('cv.tex', tex);
  assert.deepEqual(slots.map(({ text }) => text), [
    'Built internal tools',
    'Built distributed\n    services',
    'First\n    line',
    'Second\n    line',
    '{\\bfseries Lead:} Mentored\n    five engineers.',
    'Built {\\small\\begin{tabular}{ll}a&b\\end{tabular}} widget',
    'Empty label\n    wrapped line',
  ]);
  assert.equal(
    applyPatches(tex, slots.map(({ id, text }) => ({ id, text })), slots, { escape: false }),
    tex,
  );
  const patched = applyPatches(tex, [
    { id: 'item-0', text: 'Shipped tools' },
    { id: 'item-1', text: 'Ran services' },
    { id: 'item-2', text: 'Alpha' },
    { id: 'item-3', text: 'Beta' },
    { id: 'item-4', text: 'Mentored engineers.' },
    { id: 'item-5', text: 'Shipped widget' },
    { id: 'item-6', text: 'Clean bullet' },
  ], slots);
  assert.equal(patched, String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \small{\item{Shipped tools}}
  \small{\item Ran services}
  {\small \item Alpha
    \item Beta}
  \small{\item}
  \item Mentored engineers.
  \item Shipped widget
  \item[] Clean bullet
\end{itemize}
\end{document}`);
});

test('same-line boundaries, empty items, nested lists, and inline verbatim do not corrupt list structure', () => {
  const tex = String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item First bullet \item Second bullet \end{itemize}
\begin{itemize}
  \item
  \item Led platform team:
    \begin{itemize}
      \item Used \verb|\item \end{itemize}| safely
        and \\item stayed literal
    \end{itemize}
\end{itemize}
\end{document}`;

  const { slots } = buildManifest('cv.tex', tex);
  assert.deepEqual(slots.map(({ text }) => text), [
    'First bullet',
    'Second bullet',
    'Led platform team:',
    'Used \\verb|\\item \\end{itemize}| safely\n        and \\\\item stayed literal',
  ]);
  const patched = applyPatches(tex, [
    { id: 'item-0', text: 'Alpha' },
    { id: 'item-1', text: 'Beta' },
    { id: 'item-2', text: 'Managed platform group:' },
    { id: 'item-3', text: 'Built safe parsers' },
  ], slots);
  assert.equal(patched, String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item Alpha \item Beta \end{itemize}
\begin{itemize}
  \item
  \item Managed platform group:
    \begin{itemize}
      \item Built safe parsers
    \end{itemize}
\end{itemize}
\end{document}`);
});

test('inline content environments stay part of the item while list boundaries stay separate', () => {
  const tex = String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item Processed \begin{math}O(n)\end{math} records.
  \item \begin{math}O(n)\end{math} records.
  \item {\bfseries Complexity:} \begin{math}O(n \log n)\end{math}
  \item Led platform team:
    \begin{enumerate}
      \item Migrated services
    \end{enumerate}
\end{itemize}
\end{document}`;

  const { slots } = buildManifest('cv.tex', tex);
  assert.deepEqual(slots.map(({ text }) => text), [
    'Processed \\begin{math}O(n)\\end{math} records.',
    '\\begin{math}O(n)\\end{math} records.',
    '{\\bfseries Complexity:} \\begin{math}O(n \\log n)\\end{math}',
    'Led platform team:',
    'Migrated services',
  ]);
  const patched = applyPatches(tex, [
    { id: 'item-0', text: 'Processed records quickly.' },
    { id: 'item-1', text: 'Handled linear workloads.' },
    { id: 'item-2', text: 'Optimized sorting cost.' },
    { id: 'item-3', text: 'Managed platform team:' },
    { id: 'item-4', text: 'Upgraded services' },
  ], slots);
  assert.equal(patched, String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item Processed records quickly.
  \item Handled linear workloads.
  \item Optimized sorting cost.
  \item Managed platform team:
    \begin{enumerate}
      \item Upgraded services
    \end{enumerate}
\end{itemize}
\end{document}`);
});

test('grouped next item stays outside the preceding item span', () => {
  const tex = String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item First
  {\small \item Second}
  \item Third
  \small{\item Fourth}
  \item Used \LaTeX
  {\small \item Fifth}
\end{itemize}
\end{document}`;

  const { slots } = buildManifest('cv.tex', tex);
  assert.deepEqual(slots.map(({ text }) => text), [
    'First',
    'Second',
    'Third',
    'Fourth',
    'Used \\LaTeX',
    'Fifth',
  ]);
  const patched = applyPatches(tex, [
    { id: 'item-0', text: 'Alpha' },
    { id: 'item-2', text: 'Gamma' },
    { id: 'item-4', text: 'Used TeX' },
  ], slots);
  assert.equal(patched, String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item Alpha
  {\small \item Second}
  \item Gamma
  \small{\item Fourth}
  \item Used TeX
  {\small \item Fifth}
\end{itemize}
\end{document}`);
});

test('trailing standalone layout commands stay outside item replacement spans', () => {
  const tex = String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item First  % keep note
  \vspace{-2pt}
  \item Second line
    wrapped prose
  \vspace*{4pt} % tighten
  \smallskip
  \item {Third}
  \vspace{-1pt}
  \item Fourth
\end{itemize}
\end{document}`;

  const { slots } = buildManifest('cv.tex', tex);
  assert.deepEqual(slots.map(({ text }) => text), [
    'First',
    'Second line\n    wrapped prose',
    'Third',
    'Fourth',
  ]);
  const patched = applyPatches(tex, [
    { id: 'item-0', text: 'Alpha' },
    { id: 'item-1', text: 'Beta' },
    { id: 'item-2', text: 'Gamma' },
    { id: 'item-3', text: 'Delta' },
  ], slots);
  assert.equal(patched, String.raw`\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item Alpha  % keep note
  \vspace{-2pt}
  \item Beta
  \vspace*{4pt} % tighten
  \smallskip
  \item {Gamma}
  \vspace{-1pt}
  \item Delta
\end{itemize}
\end{document}`);
});

test('CLI extract and patch round-trip replaces every line of a wrapped item', () => {
  const dir = mkdtempSync(join(tmpdir(), 'latex-item-multiline-'));
  try {
    const src = join(dir, 'cv.tex');
    const manifestPath = join(dir, 'manifest.json');
    const patchPath = join(dir, 'patches.json');
    const outPath = join(dir, 'tailored.tex');
    const tex = String.raw`\documentclass[11pt]{article}
\usepackage{tabularx}
\begin{document}
\begin{itemize}
  \item Designed and built a billing pipeline handling
    50k events/sec across three regions.
  \item Reduced latency by 40\% via caching.
\end{itemize}
\end{document}
`;
    writeFileSync(src, tex);
    execFileSync(process.execPath, ['extract-latex-content.mjs', src, '--out', manifestPath], { cwd: ROOT });
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    writeFileSync(patchPath, JSON.stringify({
      slots: manifest.slots,
      patches: [{ id: 'item-0', text: 'Led billing platform architecture.' }],
    }));
    execFileSync(process.execPath, ['patch-latex-content.mjs', src, patchPath, outPath], { cwd: ROOT });
    const output = readFileSync(outPath, 'utf8');
    assert.ok(output.includes('Led billing platform architecture.'));
    assert.ok(!output.includes('50k events/sec'));
    assert.ok(output.includes('Reduced latency by 40\\% via caching.'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
