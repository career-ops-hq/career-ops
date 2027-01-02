// A one-bullet rewrite may only borrow a tool from the bullet's own cv.md entry
// without a warning (#9916). The table is the one from the issue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crossEntryToolClaims } from '../verify-cv-facts.mjs';

const CV = `## Experience

### Example Logistics — Software Engineer
January 2022 - Present

- Reduced deployment time by 40% using Python scripts.
- Maintained order services in Java.

## Projects

### Event Relay
- Built an event pipeline with Kafka and Docker.
`;
const ORIGINAL = 'Reduced deployment time by 40% using Python scripts.';

test('a tool from the same entry passes and one from another entry is reported', () => {
  assert.deepEqual(crossEntryToolClaims('Reduced deployment time by 40% using Python scripts and Java.', ORIGINAL, CV), []);
  assert.deepEqual(crossEntryToolClaims('Reduced deployment time by 40% using Python scripts and Kafka.', ORIGINAL, CV), ['kafka']);
});

test('a tool cv.md never names is left to verifyFacts, and an unchanged tool is not reported', () => {
  assert.deepEqual(crossEntryToolClaims('Reduced deployment time by 40% using Python scripts and Terraform.', ORIGINAL, CV), []);
  assert.deepEqual(crossEntryToolClaims('Cut deployment time by 40% using Python scripts.', ORIGINAL, CV), []);
});

test('a bullet two entries share cannot be told apart, so an added tool is reported', () => {
  const twin = `${CV}\n### Example Logistics — Software Engineer\n- Reduced deployment time by 40% using Python scripts.\n`;
  assert.deepEqual(crossEntryToolClaims('Reduced deployment time by 40% using Python scripts and Java.', ORIGINAL, twin), ['java']);
});

test('a tailored line that cv.md does not hold does not change which entry the bullet is from', () => {
  const original = `${ORIGINAL}\nCut release time by 40% with Python scripts.`;
  assert.deepEqual(crossEntryToolClaims('Reduced deployment time by 40% using Python scripts and Java.', original, CV), []);
  assert.deepEqual(crossEntryToolClaims('Reduced deployment time by 40% using Python scripts and Kafka.', original, CV), ['kafka']);
});

test('a bullet longer than the lookup limit still finds its own entry', () => {
  const long = `${'Reduced deployment time by 40% across every regional warehouse service, '.repeat(9)}using Python scripts.`;
  assert.ok(long.length > 500);
  const cv = CV.replace(ORIGINAL, long);
  assert.deepEqual(crossEntryToolClaims(`${long.slice(0, -1)} and Java.`, long, cv), []);
  assert.deepEqual(crossEntryToolClaims(`${long.slice(0, -1)} and Kafka.`, long, cv), ['kafka']);
});

test('a tool in a Chinese sentence is read against the entries too, spaced or not', () => {
  const zhCv = `## 工作经历

### 示例物流 — 软件工程师
- 使用Python脚本将部署时间缩短40%。
- 使用Java维护订单服务。

## 项目

### 事件中继
- 使用Kafka和Docker搭建事件管道。
`;
  const bullet = '使用Python脚本将部署时间缩短40%。';
  const spaced = text => text.replace(/([A-Za-z]+)/g, ' $1 ');
  for (const [cv, original] of [[zhCv, bullet], [spaced(zhCv), spaced(bullet)]]) {
    assert.deepEqual(crossEntryToolClaims('使用Python和Kafka将部署时间缩短40%。', original, cv), ['kafka']);
    assert.deepEqual(crossEntryToolClaims('使用Python和Java将部署时间缩短40%。', original, cv), []);
    assert.deepEqual(crossEntryToolClaims('使用Python将部署时间缩短40%。', original, cv), []);
  }
});

test('a tool name past the lookup limit is not found, and does not throw', () => {
  assert.deepEqual(crossEntryToolClaims(`Built it using ${'A'.repeat(100000)}.`, ORIGINAL, CV), []);
});
