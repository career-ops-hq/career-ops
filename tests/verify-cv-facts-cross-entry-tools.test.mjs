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

test('a tool set flush against Chinese text is matched in the rewrite, the bullet and cv.md', () => {
  const cv = '## 工作经历\n\n### 示例物流\n- 维护订单服务。\n\n## 项目\n\n### 事件中继\n- 使用Kafka搭建消息管道。\n';
  assert.deepEqual(crossEntryToolClaims('维护订单服务，使用Kafka。', '维护订单服务。', cv), ['kafka']);
  assert.deepEqual(crossEntryToolClaims('使用Kafka搭建消息管道，并使用Kafka。', '使用Kafka搭建消息管道。', cv), []);
});

test('a bullet longer than the lookup limit is still found in its own entry', () => {
  const long = `${'Kept the nightly batch jobs healthy for the warehouse team, '.repeat(9)}and reduced deployment time by 40% using Python scripts.`;
  assert.ok(long.length > 500);
  const cv = CV.replace('- Maintained order services in Java.', `- Maintained order services in Java.\n- ${long}`);
  assert.deepEqual(crossEntryToolClaims(long.replace('Python scripts.', 'Python scripts and Java.'), long, cv), []);
  assert.deepEqual(crossEntryToolClaims(long.replace('Python scripts.', 'Python scripts and Kafka.'), long, cv), ['kafka']);
});
