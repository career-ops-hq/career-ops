// tests/jd-skill-gap-ja-headers.test.mjs — Japanese requirement, preferred
// and closing headings must be recognized.
//
// REQUIREMENT_HEADER_RE's CJK list covered zh-TW / zh-CN only, so a Japanese
// posting headed 必須条件 / 応募資格 opened no requirements block and
// jd-skill-gap reported LOW CONFIDENCE (no-requirements-section) for every
// Japanese JD — while modes/ja/ already ships Japanese as a supported
// market. The same gap left 歓迎条件 (nice-to-have) unclassified and let a
// 福利厚生 (benefits) section sweep perks into "required skills".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

const { extractJdSkills, extractJdSkillsByClass } = await import(pathToFileURL(join(ROOT, 'jd-skill-gap.mjs')).href);

const BULLETS = '\n- Pythonの経験3年以上\n- Kubernetesの運用経験\n- Terraformの知識\n';
const EXPECTED = ['Kubernetes', 'Python', 'Terraform'];

for (const heading of ['必須条件', '必須要件', '必須スキル', '応募資格', '応募条件', '職務要件', '求める人材', '求める人物像', '求めるスキル', '必須条件:', '【応募資格】']) {
  test(`requirement heading ${heading} opens the block`, () => {
    const found = extractJdSkills(`${heading}${BULLETS}`).sort();
    assert.deepEqual(found, EXPECTED, `${heading}: expected ${EXPECTED.join(', ')}, got ${found.join(', ') || '(none)'}`);
  });
}

test('歓迎条件 / 歓迎スキル classify as preferred, not required', () => {
  for (const heading of ['歓迎条件', '歓迎スキル']) {
    const scan = extractJdSkillsByClass(`必須条件\n- Pythonの経験\n\n${heading}\n- Goの経験\n`);
    assert.deepEqual(scan.required, ['Python'], `${heading}: required`);
    assert.deepEqual(scan.preferred, ['Go'], `${heading}: preferred`);
  }
});

test('Japanese closing headings end the requirements block', () => {
  for (const heading of ['職務内容', '仕事内容', '業務内容', '福利厚生', '給与', '会社概要']) {
    const jd = `必須条件\n- Pythonの経験\n\n${heading}\n- Kubernetesの運用経験\n`;
    const found = extractJdSkills(jd).sort();
    assert.deepEqual(found, ['Python'], `${heading} should close the block, got ${found.join(', ') || '(none)'}`);
  }
});

test('a Japanese label inside a sentence is not a heading', () => {
  // 歓迎スキルとして… must not open a nice-to-have block, and
  // 給与計算システムの… must not close the requirements block.
  const pref = extractJdSkillsByClass('必須スキル:\n- Rust\n歓迎スキルとしてGoの経験\n- Kubernetes\n');
  assert.deepEqual([...pref.required].sort(), ['Go', 'Kubernetes', 'Rust']);
  assert.ok(pref.required.includes('Kubernetes'), 'Kubernetes stayed in the required block');
  assert.deepEqual(pref.preferred, [], 'no preferred block was opened by prose');
  const payroll = extractJdSkillsByClass('必須スキル\n- Rust\n給与計算システムの Python 開発経験\n- Docker\n');
  assert.deepEqual(payroll.required, ['Rust', 'Python', 'Docker']);
  // 必須スキルとして… is prose too: with no real heading nothing is a block.
  const inline = extractJdSkillsByClass('必須スキルとしてPythonの経験を求めます\n- Docker\n');
  assert.equal(inline.sawRequired, false);
});

test('Japanese headings still work bare, bracketed, with a colon or a qualifier', () => {
  for (const heading of ['歓迎スキル', '歓迎スキル：', '【歓迎スキル】', '歓迎条件・スキル', '## 歓迎スキル']) {
    const scan = extractJdSkillsByClass(`必須スキル\n- Rust\n${heading}\n- Docker\n`);
    assert.deepEqual(scan.preferred, ['Docker'], heading);
  }
  for (const heading of ['給与', '給与:', '給与：', '【給与】', '## 給与', '給与・待遇']) {
    const scan = extractJdSkillsByClass(`必須スキル\n- Rust\n${heading}\n- Docker\n`);
    assert.deepEqual(scan.required, ['Rust'], heading);
  }
});

test('an ASCII parenthesis qualifier and closing hashes do not hide a Japanese heading', () => {
  for (const heading of ['必須条件(経験者)', '必須条件（経験者）', '## 必須条件 ##', '## 必須条件##']) {
    const scan = extractJdSkillsByClass(`${heading}\n- Rust\n- Docker\n`);
    assert.deepEqual([...scan.required].sort(), ['Docker', 'Rust'], heading);
  }
  const preferred = extractJdSkillsByClass('必須スキル\n- Rust\n## 歓迎スキル ##\n- Docker\n');
  assert.deepEqual(preferred.required, ['Rust']);
  assert.deepEqual(preferred.preferred, ['Docker']);
  for (const heading of ['給与(月給)', '給与（月給）', '## 給与 ##']) {
    const scan = extractJdSkillsByClass(`必須スキル\n- Rust\n${heading}\n- Docker\n`);
    assert.deepEqual(scan.required, ['Rust'], heading);
  }
  // A longer word that merely starts with the label is still prose.
  const prose = extractJdSkillsByClass('必須スキル\n- Rust\n給与計算(経理)システムの Python 開発経験\n- Docker\n');
  assert.deepEqual(prose.required, ['Rust', 'Python', 'Docker']);
});

test('a Japanese heading with a parenthetical keeps its skill list or its qualifier', () => {
  // A skill list in the parentheses is read; a qualifier is not a skill.
  const list = extractJdSkillsByClass('必須条件(Python、Docker)\n- Rust\n');
  assert.deepEqual([...list.required].sort(), ['Docker', 'Python', 'Rust']);
  const qualifier = extractJdSkillsByClass('必須条件(経験者)\n- Rust\n');
  assert.deepEqual(qualifier.required, ['Rust']);
  // A complete preferred label with a qualifier is a section heading, so the
  // bullet after it is preferred, not required.
  for (const heading of ['歓迎スキル(経験者)', '歓迎スキル（任意）', '## 歓迎スキル(任意) ##']) {
    const scan = extractJdSkillsByClass(`必須スキル\n- Rust\n${heading}\n- Docker\n`);
    assert.deepEqual(scan.required, ['Rust'], heading);
    assert.deepEqual(scan.preferred, ['Docker'], heading);
  }
  const preferredList = extractJdSkillsByClass('必須スキル\n- Rust\n歓迎スキル(Go、Kubernetes)\n- Docker\n');
  assert.deepEqual([...preferredList.preferred].sort(), ['Docker', 'Go', 'Kubernetes']);
  // A sentence that merely starts with the label is still prose.
  const prose = extractJdSkillsByClass('必須スキル\n- Rust\n歓迎スキルとして(Go)の経験\n- Docker\n');
  assert.equal(prose.sawPreferred, false);
});

test('歓迎要件, the documented pair of 必須要件, heads a preferred block', () => {
  for (const heading of ['歓迎要件', '歓迎要件:', '【歓迎要件】', '## 歓迎要件', '歓迎要件(経験者)']) {
    const scan = extractJdSkillsByClass(`必須要件\n- Rust\n${heading}\n- Docker\n`);
    assert.deepEqual(scan.required, ['Rust'], heading);
    assert.deepEqual(scan.preferred, ['Docker'], heading);
  }
  const list = extractJdSkillsByClass('必須要件\n- Rust\n歓迎要件(Go、Kubernetes)\n- Docker\n');
  assert.deepEqual([...list.preferred].sort(), ['Docker', 'Go', 'Kubernetes']);
  // Prose that starts with the label is still prose.
  assert.equal(extractJdSkillsByClass('必須要件\n- Rust\n歓迎要件として Docker の経験\n- Go\n').sawPreferred, false);
});

test('a label followed by a parenthetical and more prose is a sentence, not a heading', () => {
  // Inside an open block, "必須条件(Python、Docker)を満たす方" is a requirement line:
  // its skills are read and it does not switch the block.
  const inBlock = extractJdSkillsByClass('必須スキル\n- Rust\n必須条件(Python、Docker)を満たす方\n- Go\n');
  assert.deepEqual([...inBlock.required].sort(), ['Docker', 'Go', 'Python', 'Rust']);
  // A preferred label with prose after the parenthetical does not open a preferred block.
  const pref = extractJdSkillsByClass('必須スキル\n- Rust\n歓迎要件(Go)を満たす方\n- Docker\n');
  assert.equal(pref.sawPreferred, false);
  assert.ok(pref.required.includes('Docker'), 'Docker stays in the required block');
  // The complete heading forms still work.
  assert.deepEqual([...extractJdSkillsByClass('必須条件(Python、Docker)\n- Rust\n').required].sort(), ['Docker', 'Python', 'Rust']);
  assert.deepEqual(extractJdSkillsByClass('必須スキル\n- Rust\n歓迎スキル(経験者)\n- Docker\n').preferred, ['Docker']);
});

test('a colon after the closing parenthetical still ends the heading', () => {
  for (const heading of ['給与(月給):', '給与（月給）：']) {
    const scan = extractJdSkillsByClass(`必須スキル\n- Rust\n${heading}\n- Docker\n`);
    assert.deepEqual(scan.required, ['Rust'], `${heading} closes the block`);
  }
  // A skill list before the colon is read, and a qualifier adds nothing.
  assert.deepEqual([...extractJdSkillsByClass('必須条件(Python、Docker):\n- Rust\n').required].sort(), ['Docker', 'Python', 'Rust']);
  assert.deepEqual(extractJdSkillsByClass('必須スキル\n- Rust\n歓迎スキル(経験者)：\n- Docker\n').preferred, ['Docker']);
  // Prose after the parenthetical is still prose, colon or not.
  const prose = extractJdSkillsByClass('必須スキル\n- Rust\n給与(月給)を含む:\n- Docker\n');
  assert.deepEqual(prose.required, ['Rust', 'Docker']);
});

test('a colon inside or after the parenthetical does not hide its skills', () => {
  // The complete parenthetical heading is matched before the colon split.
  for (const heading of ['必須条件(Python: 3年以上):', '必須条件(Python: 3年以上)', '必須条件（Python：3年以上）']) {
    const scan = extractJdSkillsByClass(`${heading}\n- Rust\n`);
    assert.deepEqual([...scan.required].sort(), ['Python', 'Rust'], heading);
  }
  // Ordinary colon headings and the other forms keep working.
  assert.deepEqual([...extractJdSkillsByClass('必須条件: Python、Docker\n- Rust\n').required].sort(), ['Docker', 'Python', 'Rust']);
  assert.deepEqual([...extractJdSkillsByClass('【必須条件(Python、Docker)】\n- Rust\n').required].sort(), ['Docker', 'Python', 'Rust']);
  assert.deepEqual(extractJdSkillsByClass('必須条件(経験者)\n- Rust\n').required, ['Rust']);
});
