// tests/privacy-guard-whitespace.test.mjs — a configured text value matches
// whatever whitespace separates its words.
//
// A name wrapped across a line in a PDF ("Jordan\nPlaceholder"), pasted with a
// no-break space, or typed with two spaces is the same name. The guard blocked
// "Jordan Placeholder" but let each of those spellings reach the LLM, and
// redact mode and `pii-workspace.mjs scrub` left them in the clear the same way.
// Every value here is FICTIONAL. No network call is made.
//
// Run:  node --test tests/privacy-guard-whitespace.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  PrivacyGuard,
  PrivacyGuardError,
  CATEGORY,
  normalizeValue,
  configuredTextPattern,
  redactConfiguredText,
} from '../lib/privacy-guard.mjs';
import { assertLlmRequestAllowed } from '../lib/llm-outbound.mjs';
import { wrapFetch } from '../lib/pii-interceptor.mjs';
import { scrub, rehydrate, findReadableValues } from '../pii-workspace.mjs';

const NAME = 'Jordan Placeholder';
const GAPS = Object.freeze({
  'two spaces': '  ',
  'a no-break space': '\u00a0',
  'a line break': '\n',
  'a Windows line break': '\r\n',
  'a tab': '\t',
  'a narrow no-break space': '\u202f',
});
const spelled = (gap) => `Jordan${gap}Placeholder`;

function guardFor(values = [NAME]) {
  return new PrivacyGuard({ values, autoDetect: { email: false, phone: false } });
}

const textFindings = (guard, payload) =>
  guard.inspect(payload).filter((f) => f.category === CATEGORY.CONFIGURED_TEXT);

test('normalizeValue folds whitespace runs in a text key', () => {
  for (const gap of Object.values(GAPS)) {
    assert.deepEqual(normalizeValue(spelled(gap)), { kind: 'text', key: 'jordan placeholder' });
  }
  // The length floor applies to the folded key.
  assert.equal(normalizeValue('ab \u00a0 c'), null);
});

test('inspect finds the value whatever whitespace separates its words', () => {
  const guard = guardFor();
  for (const [label, gap] of Object.entries(GAPS)) {
    const value = spelled(gap);
    assert.equal(textFindings(guard, `Cover letter by ${value}.`).length, 1, `plain text with ${label}`);
    // In a JSON body a line break is an escape (\n), seen only in the decoded string.
    assert.equal(textFindings(guard, { text: `Cover letter by ${value}.` }).length, 1, `JSON body with ${label}`);
    assert.equal(
      textFindings(guard, JSON.stringify({ messages: [{ content: `by ${value}` }] })).length,
      1,
      `serialized JSON with ${label}`,
    );
  }
});

test('a value configured with irregular spacing still matches the plain spelling', () => {
  for (const gap of Object.values(GAPS)) {
    const guard = guardFor([spelled(gap)]);
    assert.equal(textFindings(guard, `Signed, ${NAME}`).length, 1);
  }
});

test('a one-word value is still found when no key needs folding', () => {
  const guard = guardFor(['Nightingale']);
  assert.equal(guard.spacedText, false);
  assert.equal(textFindings(guard, 'Project\u00a0Nightingale\nstarts').length, 1);
  assert.equal(textFindings(guard, { text: 'Project\tNIGHTINGALE' }).length, 1);
});

test('separate words are not joined into a match', () => {
  const guard = guardFor();
  assert.deepEqual(textFindings(guard, 'Jordan wrote to the Placeholder team.'), []);
  assert.deepEqual(textFindings(guard, 'Jordan, Placeholder'), []);
});

test('the outbound gate refuses a request carrying a wrapped name', () => {
  const guard = guardFor();
  for (const gap of Object.values(GAPS)) {
    assert.throws(
      () =>
        assertLlmRequestAllowed(
          'https://api.openai.com/v1/responses',
          JSON.stringify({ input: `Cover letter by ${spelled(gap)}` }),
          { guard, allowRedact: false },
        ),
      PrivacyGuardError,
    );
  }
});

test('redact mode replaces a wrapped name and rehydrates the configured spelling', async () => {
  const guard = guardFor();
  for (const [label, gap] of Object.entries(GAPS)) {
    let forwarded = null;
    const wrapped = wrapFetch(
      async (_url, init) => {
        forwarded = init?.body;
        const wire = JSON.stringify({ echo: JSON.parse(forwarded).input });
        return { ok: true, text: async () => wire, json: async () => JSON.parse(wire) };
      },
      { guard, redact: true },
    );
    const response = await wrapped('https://api.openai.com/v1/responses', {
      method: 'POST',
      body: JSON.stringify({ input: `Cover letter by ${spelled(gap)}.` }),
    });
    const sent = JSON.parse(forwarded).input;
    assert.equal(sent, 'Cover letter by {{PRIVACY_REDACTED_1}}.', `${label}: redacted`);
    assert.ok(!/jordan|placeholder/i.test(forwarded), `${label}: no part of the name is sent`);
    assert.equal((await response.json()).echo, `Cover letter by ${NAME}.`, `${label}: rehydrated`);
  }
});

test('a merged span rehydrates into a response whose raw text is still valid JSON', async () => {
  const guard = guardFor([NAME, 'Candidate Jordan']);
  let forwarded = null;
  const wrapped = wrapFetch(
    async (_url, init) => {
      forwarded = init?.body;
      const wire = JSON.stringify({ echo: JSON.parse(forwarded).input });
      return { ok: true, text: async () => wire, json: async () => JSON.parse(wire) };
    },
    { guard, redact: true },
  );
  const response = await wrapped('https://api.openai.com/v1/responses', {
    method: 'POST',
    body: JSON.stringify({ input: 'Candidate Jordan\nPlaceholder applied' }),
  });
  assert.equal(JSON.parse(forwarded).input, '{{PRIVACY_REDACTED_1}} applied');
  // The merged span holds a line break from the request; it is put back folded.
  assert.equal(JSON.parse(await response.text()).echo, 'Candidate Jordan Placeholder applied');
});

test('the redact-mode preflight clears a wrapped name and keeps refusing other findings', () => {
  const guard = new PrivacyGuard({ values: [NAME, 5550100199] });
  const url = 'https://api.openai.com/v1/responses';
  const wrappedName = JSON.stringify({ input: `by ${spelled('\u00a0')}` });
  assert.equal(assertLlmRequestAllowed(url, wrappedName, { guard, allowRedact: true }).allowed, true);
  assert.throws(() => assertLlmRequestAllowed(url, wrappedName, { guard, allowRedact: false }), PrivacyGuardError);
  assert.throws(
    () => assertLlmRequestAllowed(url, JSON.stringify({ input: `by ${spelled('\n')}, 555 010 0199` }), { guard, allowRedact: true }),
    PrivacyGuardError,
  );
});

test('inspect folds a pre-serialized haystack too', () => {
  const guard = guardFor();
  const haystack = `Cover letter by ${spelled('\r\n')}`;
  assert.equal(guard.inspect(null, { haystack }).filter((f) => f.category === CATEGORY.CONFIGURED_TEXT).length, 1);
});

test('redactConfiguredText covers a wrapped name inside an overlapping longer value', () => {
  const guard = guardFor([NAME, 'Candidate Jordan']);
  const out = redactConfiguredText('Candidate\u00a0Jordan\nPlaceholder applied', guard, () => '[X]');
  assert.equal(out, '[X] applied');
});

test('redactConfiguredText finds an occurrence that starts inside an earlier one', () => {
  const guard = guardFor(['Alex Kim Alex']);
  for (const text of ['Alex Kim Alex Kim Alex', 'Alex  Kim Alex Kim Alex', 'Alex Kim Alex\nKim Alex']) {
    assert.equal(redactConfiguredText(`${text} applied`, guard, () => '[X]'), '[X] applied', JSON.stringify(text));
  }
  // In a JSON body each string is redacted the same way.
  const body = JSON.stringify({ text: 'Alex  Kim Alex Kim Alex applied' });
  assert.equal(JSON.parse(redactConfiguredText(body, guard, () => '[X]')).text, '[X] applied');
});

test('pii-workspace scrub tokenizes a wrapped name and restore puts the file back byte for byte', () => {
  const guard = guardFor();
  const text = `# CV\n\n${spelled('\n')} — ${spelled('\u00a0')} — ${NAME}\n`;
  const map = {};
  const scrubbed = scrub(text, guard, map);
  assert.ok(!/jordan|placeholder/i.test(scrubbed), scrubbed);
  assert.equal(rehydrate(scrubbed, map), text);
});

test('pii-workspace scrub leaves no part of a value an overlapping longer value took', () => {
  const guard = guardFor(['Candidate is Jordan', NAME]);
  for (const text of ['Candidate\nis Jordan Placeholder', 'Candidate is Jordan Placeholder', 'Candidate is Jordan\u00a0Placeholder.']) {
    const map = {};
    const scrubbed = scrub(text, guard, map);
    assert.ok(!/jordan|placeholder|candidate/i.test(scrubbed), `${JSON.stringify(text)} -> ${scrubbed}`);
    assert.equal(rehydrate(scrubbed, map), text);
  }
  // Separate occurrences keep separate tokens.
  const map = {};
  assert.equal(scrub(`${NAME} and Candidate is Jordan`, guard, map), 'PRIVACY_VALUE_2 and PRIVACY_VALUE_1');
});

test('pii-workspace scrub finds an occurrence that starts inside an earlier one', () => {
  // "Alex Kim Alex" occurs twice in "Alex Kim Alex Kim Alex", the second
  // starting at the first one's last word.
  const guard = guardFor(['Alex Kim Alex', 'Alex Placeholder']);
  for (const text of ['Alex Kim Alex Kim Alex', 'Alex  Kim Alex Kim Alex Placeholder', 'Alex Kim Alex Kim Alex Placeholder']) {
    const map = {};
    const scrubbed = scrub(text, guard, map);
    assert.ok(!/alex|kim|placeholder/i.test(scrubbed), `${JSON.stringify(text)} -> ${scrubbed}`);
    assert.equal(rehydrate(scrubbed, map), text);
  }
});

test('a value that spans JSON punctuation is found in a JSON body with its own spacing', () => {
  const fragment = '"note":  "Jordan Placeholder"';
  const guard = guardFor([fragment]);
  assert.equal(guard.spacedJsonText, true);
  assert.equal(textFindings(guard, `{${fragment}}`).length, 1);
  assert.equal(textFindings(guard, `{"a":1,${fragment},"b":[2]}`).length, 1);
  // Pretty-printed JSON puts a line break where the value has two spaces.
  assert.equal(textFindings(guard, '{"note":\n "Jordan Placeholder"}').length, 1);
  assert.equal(guardFor().spacedJsonText, false);
});

test('redact mode writes a configured line break back escaped in response.text()', async () => {
  const guard = guardFor(['Jordan\nPlaceholder']);
  let forwarded = null;
  const wrapped = wrapFetch(
    async (_url, init) => {
      forwarded = init?.body;
      const wire = JSON.stringify({ echo: JSON.parse(forwarded).input });
      return { ok: true, text: async () => wire, json: async () => JSON.parse(wire) };
    },
    { guard, redact: true },
  );
  const response = await wrapped('https://api.openai.com/v1/responses', {
    method: 'POST',
    body: JSON.stringify({ input: `Cover letter by ${NAME}.` }),
  });
  assert.equal(JSON.parse(forwarded).input, 'Cover letter by {{PRIVACY_REDACTED_1}}.');
  // The configured spelling comes back, escaped, so the raw text still parses.
  assert.equal(JSON.parse(await response.text()).echo, 'Cover letter by Jordan\nPlaceholder.');
});

test('redact mode keeps a response that is one JSON string valid in response.text()', async () => {
  const guard = guardFor(['Jordan\nPlaceholder']);
  const wrapped = wrapFetch(
    async (_url, init) => {
      const wire = ` ${JSON.stringify(JSON.parse(init.body).input)}\n`;
      return { ok: true, text: async () => wire, json: async () => JSON.parse(wire) };
    },
    { guard, redact: true },
  );
  const response = await wrapped('https://api.openai.com/v1/responses', {
    method: 'POST',
    body: JSON.stringify({ input: `Cover letter by ${NAME}.` }),
  });
  const text = await response.text();
  assert.equal(JSON.parse(text), 'Cover letter by Jordan\nPlaceholder.');
  assert.match(text, /^ ".*"\n$/s);
});

test('a body with a no-break space around a quoted string is plain text in response.text()', async () => {
  const guard = guardFor(['Jordan\nPlaceholder']);
  const wrapped = wrapFetch(
    async (_url, init) => {
      const wire = `\u00a0${JSON.stringify(JSON.parse(init.body).input)}`;
      return { ok: true, text: async () => wire, json: async () => JSON.parse(wire) };
    },
    { guard, redact: true },
  );
  const response = await wrapped('https://api.openai.com/v1/responses', {
    method: 'POST',
    body: JSON.stringify({ input: `Cover letter by ${NAME}.` }),
  });
  // Not JSON, so the configured value goes back as written, line break and all.
  assert.equal(await response.text(), '\u00a0"Cover letter by Jordan\nPlaceholder."');
});

test('pii-workspace scrub merges overlapping values in a file with many existing tokens', () => {
  const guard = guardFor(['Candidate is Jordan', NAME]);
  const text = `${'PRIVACY_VALUE_1 '.repeat(150000)}Candidate is Jordan Placeholder`;
  const map = { PRIVACY_VALUE_1: 'Earlier Value' };
  const scrubbed = scrub(text, guard, map);
  assert.ok(scrubbed.endsWith(' PRIVACY_VALUE_2'));
  assert.equal(map.PRIVACY_VALUE_2, 'Candidate is Jordan Placeholder');
});

test('pii-workspace status counts a wrapped name as readable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pii-ws-space-'));
  try {
    fs.writeFileSync(path.join(dir, 'notes.md'), `Met ${spelled('\n')} and ${spelled('\u00a0')}.\n`);
    fs.writeFileSync(path.join(dir, 'other.md'), 'Jordan wrote to the Placeholder team.\n');
    assert.deepEqual(findReadableValues(guardFor(), dir), [{ file: 'notes.md', count: 2 }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('configuredTextPattern escapes the value and lets any whitespace run stand for a gap', () => {
  const re = new RegExp(configuredTextPattern('jane (a.) doe'), 'i');
  assert.ok(re.test('Jane\u00a0(A.)\n\tDoe'));
  assert.ok(!re.test('Jane (Ax) Doe'), 'the dot is literal');
  assert.ok(!re.test('Jane(A.)Doe'), 'a gap needs at least one whitespace character');
  // Whitespace at the ends of a hand-built key does not swallow the text around it.
  assert.equal(configuredTextPattern(' jane doe\n'), configuredTextPattern('jane doe'));
  assert.ok(!new RegExp(configuredTextPattern('   ')).test('a  b'), 'a key with no words matches nothing');
});
