import { hardMismatch, jaccardSimilarity, recommendCvReuse, tokenize } from '../jd-similarity.mjs';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail } from './helpers.mjs';

console.log('\njd-similarity.mjs — JD similarity and CV reuse');

function ok(label, cond) {
  if (cond) pass(label);
  else fail(label);
}

ok('tokenization is case-insensitive', tokenize('React react TypeScript').size === 2);
ok('tokenization keeps technical punctuation', tokenize('Node.js C++ C# F#').has('node.js'));
ok('tokenization preserves plus/hash language suffixes', ['c++', 'c#', 'f#'].every(token => tokenize(`Build with ${token}`).has(token)));
ok('identical text scores 1', jaccardSimilarity('Vue React Node', 'Vue React Node') === 1);
ok('unrelated text scores 0', jaccardSimilarity('Flutter mobile', '法律 财务') === 0);
ok('high similarity recommends reuse', recommendCvReuse('Vue React TypeScript Node.js', 'React TypeScript Node.js Vue').decision === 'reuse');
ok('medium similarity recommends edits', recommendCvReuse('Vue React TypeScript Node.js', 'React TypeScript Python Node.js').decision === 'reuse-with-edits');
ok('low similarity recommends regeneration', recommendCvReuse('Flutter Android iOS', '法律 财务 审计').decision === 'regenerate');
ok('level mismatch blocks reuse', hardMismatch('高级 React 工程师', '实习生 React 开发') === true);
const mismatchedRecommendation = recommendCvReuse('Senior React TypeScript Node.js platform engineer', 'Junior React TypeScript Node.js platform engineer');
ok('level mismatch overrides a high-similarity reuse recommendation', mismatchedRecommendation.decision === 'regenerate');
ok('level mismatch reports its exact reason', mismatchedRecommendation.reason === 'level-mismatch');
ok('level match does not block reuse', hardMismatch('远程 React 实习生', 'Flutter 实习生') === false);
ok('seniority matching uses whole words', hardMismatch('International React Engineer', 'Intermediate React Engineer') === false);
ok('leadership does not imply lead seniority', hardMismatch('Leadership platform role', 'Senior platform role') === false);

// Chinese has no spaces between words, so a run of Han characters is split into
// overlapping character pairs instead of being kept as one clause-long token.
const ZH_POSTING = '岗位职责：负责后端服务开发，使用Go和Kubernetes构建高并发系统。任职要求：三年以上后端开发经验，熟悉MySQL和Redis。';
const ZH_REWORDED = '职位描述：参与后端系统的设计与开发，基于Go与Kubernetes搭建高并发服务。我们希望你：熟悉MySQL、Redis，有三年以上后端经验。';
ok('Latin terms inside Chinese text become their own tokens',
  ['go', 'kubernetes', 'mysql', 'redis'].every(token => tokenize(ZH_POSTING).has(token)));
ok('Chinese text is tokenized into character pairs', tokenize('后端开发').has('后端') && tokenize('后端开发').has('开发'));
{
  // 𠮷 is outside the BMP (two UTF-16 units), so pairs are built by code point.
  const tokens = [...tokenize('𠮷野家')];
  ok('a Han character outside the BMP pairs whole',
    tokens.length === 2 && tokens[0] === '𠮷野' && tokens[1] === '野家');
}
// Japanese mixes kanji and kana in one word, so the verbs must not be cut off.
ok('a Japanese word that mixes kanji and kana stays whole',
  tokenize('設計を行う').has('設計を行う')
  && recommendCvReuse('ソフトウェア 設計を行う', 'ソフトウェア 設計を学ぶ').decision !== 'reuse');
ok('Chinese stop words are removed inside a run', !tokenize('负责后端开发').has('负责'));
ok('one changed character in a Chinese posting keeps the reuse recommendation',
  recommendCvReuse(ZH_POSTING, ZH_POSTING.replace('三年', '五年')).decision === 'reuse');
const ZH_UNRELATED = '财务审计岗位：负责年度报表审计与税务申报，熟悉会计准则。';
ok('a reworded Chinese posting for the same role scores above an unrelated one',
  jaccardSimilarity(ZH_POSTING, ZH_REWORDED) > 0.25 && jaccardSimilarity(ZH_POSTING, ZH_UNRELATED) < 0.1);

try {
  execFileSync(process.execPath, [fileURLToPath(new URL('../jd-similarity.mjs', import.meta.url)), '/tmp/does-not-exist-jd.txt', '/tmp/does-not-exist-cv.txt'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  ok('CLI reports missing files cleanly', false);
} catch (error) {
  ok('CLI reports missing files cleanly', /Unable to read input files/.test(error.stderr));
}

// --- CLI flag parsing ---

const cliPath = fileURLToPath(new URL('../jd-similarity.mjs', import.meta.url));
const runCli = (...args) =>
  execFileSync(process.execPath, [cliPath, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

try {
  ok('--help prints usage and exits 0', /Usage:/.test(runCli('--help')));
} catch {
  ok('--help prints usage and exits 0', false);
}

try {
  runCli('--bogus', 'a.md', 'b.md');
  ok('unknown flag exits non-zero and names the flag', false);
} catch (error) {
  ok('unknown flag exits non-zero and names the flag', /--bogus/.test(String(error.stderr)));
}

try {
  runCli('only-one-path.txt');
  ok('a single positional path exits 1 with the arity error', false);
} catch (error) {
  ok('a single positional path exits 1 with the arity error',
    error.status === 1 && String(error.stderr).includes('Error: expected two file paths.'));
}

try {
  runCli('a.md', 'b.md', 'c.md');
  ok('a third positional path exits 1 with the arity error', false);
} catch (error) {
  ok('a third positional path exits 1 with the arity error',
    error.status === 1 && /expected two file paths/.test(String(error.stderr)));
}

const tmpDir = mkdtempSync(join(tmpdir(), 'jd-similarity-test-'));
try {
  const NEW_JD = 'Senior React TypeScript Node.js platform engineer, distributed systems';
  const PREVIOUS = 'Senior React TypeScript Node.js platform engineer, Vue, GraphQL';
  const newJdPath = join(tmpDir, 'new-jd.txt');
  const previousPath = join(tmpDir, 'previous-cv.txt');
  writeFileSync(newJdPath, NEW_JD);
  writeFileSync(previousPath, PREVIOUS);

  ok('two real paths produce the same output as before',
    runCli(newJdPath, previousPath).trim() === JSON.stringify(recommendCvReuse(NEW_JD, PREVIOUS), null, 2));
} catch {
  ok('two real paths produce the same output as before', false);
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

