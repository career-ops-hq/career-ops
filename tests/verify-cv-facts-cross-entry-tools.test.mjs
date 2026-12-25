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
