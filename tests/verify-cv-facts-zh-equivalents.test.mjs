// tests/verify-cv-facts-zh-equivalents.test.mjs — a truthful Chinese CV passes
// when it words a fact differently from cv.md, and an untrue one still blocks.
//
// The gate blocked a school and degree copied from a sentence without spaces, a
// reordered 、 list, "¥500万" for "500万元", "3人" for "3个人", and every count in
// a Chinese CV made from an English cv.md. Each group pairs the wording that has
// to pass with the invention closest to it.
//
// All names and figures are synthetic.
import { pass, fail, rmSync } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { auditClaims, metricClaims, skillToolClaims, verifyFacts } from '../verify-cv-facts.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };
const work = mkdtempSync(join(tmpdir(), 'cv-facts-zh-equivalents-'));
const src = join(work, 'cv.md');
const cfg = join(work, 'cfg.json');
writeFileSync(cfg, '{}');

const check = (source, html) => {
  writeFileSync(src, source);
  const result = verifyFacts(`<html><body>${html}</body></html>`, { sourcePaths: [src], configPath: cfg });
  return [...result.invented, ...result.unsupportedFacts.map(({ value }) => value)];
};
const p = text => `<p>${text}</p>`;
const skills = text => `<div class="skill-item">${text}</div>`;
const school = (degree, org) => `<div class="edu-title">${degree} <span class="edu-org">${org}</span></div>`;
const table = (rows, run) => { for (const [input, target, expected] of rows) assert.deepStrictEqual(run(input, target), expected, `${input} -> ${target}`); };

const CV = '# 张三\n\n## 工作经历\n- 使用Go、Kafka、Docker和Kubernetes搭建微服务\n\n## 教育经历\n2012-2016 示例大学计算机科学与技术学士\n';

try {
  console.log('\nverify-cv-facts — Chinese wordings of one fact compare equal');

  ok('a skill list is read name by name, and matches names set flush in Chinese prose', () => {
    table([
      [CV, 'Kubernetes、Go、Kafka', []],
      [CV, 'Go，Docker；Kafka', []],
      [CV, 'Go和Docker', []],
      [CV, 'Go、Rust', ['rust']],
      [CV, 'Go和Rust', ['rust']],
      ['使用Golang开发', 'Go', ['go']],
    ], (source, list) => check(source, skills(list)));
    assert.deepStrictEqual(skillToolClaims(skills('Vue3 与 React')).map(({ value }) => value), ['vue3', 'react']);
  });

  ok('Japanese and Korean set a Latin name flush too', () => {
    assert.deepStrictEqual(check('KubernetesとTerraformを使用', skills('Terraform, Kubernetes')), []);
    assert.deepStrictEqual(check('Kubernetes를 사용', skills('Kubernetes, Terraform')), ['terraform']);
  });

  ok('a school and a degree are found in a sentence without spaces', () => {
    table([
      [CV, ['计算机科学与技术学士', '示例大学'], []],
      ['毕业于示例理工大学计算机系', ['', '示例理工大学'], []],
      [CV, ['计算机科学与技术学士', '虚构大学'], ['虚构大学']],
      [CV, ['计算机科学与技术博士', '示例大学'], ['计算机科学与技术博士']],
    ], (source, [degree, org]) => check(source, school(degree, org)));
  });

  ok('part of another name is not that school', () => {
    table([
      ['就读于示例大学附属中学', '示例大学', ['示例大学']],
      ['毕业于新示例大学', '示例大学', ['示例大学']],
      ['参观示例大学城', '示例大学', ['示例大学']],
    ], (source, org) => check(source, school('', org)));
  });

  ok('only a school, degree or employer is looked up inside a sentence', () => {
    assert.deepStrictEqual(check('就职于示例科技公司后端组', '<span class="job-company">示例科技公司</span>'), []);
    assert.deepStrictEqual(check('获得示例创新大奖提名', '<div class="award-title">示例创新大奖</div>'), ['示例创新大奖']);
  });

  ok('万 and 亿 stay with the currency, and the currency still counts', () => {
    table([
      ['营收500万元', '营收¥500万', []],
      ['营收500萬元', '营收¥500万', []],
      ['营收人民币1.5亿', '营收CNY 1.5亿', []],
      ['营收$500万', '营收USD 500万', []],
      ['营收500万美元', '营收$500万', []],
      ['营收500万元', '营收$500万', ['$500万']],
      ['营收500万元', '营收¥800万', ['¥800万', '800万']],
      ['营收500元', '营收¥500万', ['¥500万', '500万']],
    ], (source, text) => check(source, p(text)));
  });

  ok('个人 counts people, except where it means "personal"', () => {
    table([
      ['带领3个人团队', '带领3人团队', []],
      ['带领三个人', '带领3名工程师', []],
      ['带领3个人团队', '带领8人团队', ['8人']],
    ], (source, text) => check(source, p(text)));
    assert.ok(!metricClaims('完成3个人项目').has('3人'));
  });

  ok('a Chinese CV is checked against an English cv.md, and the other way round', () => {
    const english = '8 years of experience, led 30 engineers. 3 million requests a day, 2x faster, shipped in 6 months.';
    const chinese = '拥有8年经验，带领30人团队，速度提升2倍，6个月上线。';
    table([
      [english, '拥有8年经验，带领30人团队，日均300万次请求，速度提升2倍，6个月上线。', []],
      [english, '拥有9年经验，带领40人团队，日均500万次请求，速度提升3倍，8个月上线。', ['9年', '40人', '500万', '3倍', '8个月']],
      [chinese, '8 years of experience leading 30 people, 2x faster, shipped in 6 months.', []],
      [chinese, 'Led 30 engineers for 9 years.', ['30 engineers', '9 years']],
    ], (source, text) => auditClaims(text, source).invented);
  });

  ok('a count right after a Chinese comma is read, and a grouped figure stays whole', () => {
    assert.deepStrictEqual(auditClaims('6个月上线', '速度提升2倍，6个月上线').invented, []);
    assert.deepStrictEqual(auditClaims('速度提升2倍，8个月上线', '速度提升2倍，6个月上线').invented, ['8个月']);
    assert.deepStrictEqual([...metricClaims('服务1,200家')], ['1200家']);
    assert.deepStrictEqual([...metricClaims('积累3.5年')], ['3.5年']);
  });

  ok('a customer count does not become a team', () => {
    assert.deepStrictEqual(auditClaims('带领30人团队', 'Served 30 customers').invented, ['30人']);
  });

  ok('an English CV and an English source are compared as before', () => {
    assert.deepStrictEqual(auditClaims('Led 30 people', 'Led 30 engineers').invented, ['30 people']);
    assert.deepStrictEqual(check('Built it in Golang.', skills('Go')), ['go']);
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
