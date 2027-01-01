import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePriorityOverrides, matchPriorityOverride, prescore } from '../prescore.mjs';

const brief = (body) => '## Priority Override List\n' + body;

for (const [name, body, expected] of [
  ['numbered bullets', '1. Acme\n2) Beta Corp\n', ['Acme', 'Beta Corp']],
  ['plus bullets', '+ Acme\n+ Beta\n', ['Acme', 'Beta']],
  ['colon before the reason', '- Acme: warm intro\n', ['Acme']],
  ['unspaced em dash before the reason', '- Acme—warm intro\n', ['Acme']],
  ['horizontal rule is not a company', '- Acme\n---\n- Beta\n', ['Acme', 'Beta']],
  ['hyphen inside a name stays', '- Ex-Corp — reason\n', ['Ex-Corp']],
  ['en dash inside a name stays', '- Smith–Jones\n', ['Smith–Jones']],
  ['italic note line is not a bullet', '- Acme\n*Note: apply directly*\n**Important:** check visa\n', ['Acme']],
  ['unspaced hyphen and bullet-dot entries keep working', '-Acme\n•Beta\n', ['Acme', 'Beta']],
  ['separators inside Markdown link labels stay intact', '- [Acme: Labs](https://example.com) — warm\n- [Gamma — Core](https://gamma.example)\n', ['Acme: Labs', 'Gamma — Core']],
  ['bold and link entries unwrap cleanly', '- **Acme B.V.** — warm\n- [Beta](https://beta.example) — referral\n', ['Acme B.V.', 'Beta']],
]) {
  test('priority list: ' + name, () => {
    assert.deepEqual(parsePriorityOverrides(brief(body)), expected);
  });
}

test('a priority company written as "Acme: reason" still bypasses the gate', () => {
  const profile = { target_roles: { primary: ['Backend Engineer'] }, pipeline: { prescore: { enabled: true } } };
  const jd = 'Title: Registered Nurse\nCompany: Acme\n## Requirements\n- Rust\n- Go\n- Haskell\n';
  const priorityCompanies = parsePriorityOverrides(brief('- Acme: warm intro\n'));
  const result = prescore({ jdText: jd, cvText: 'Python', profile, priorityCompanies });
  assert.equal(result.verdict, 'proceed');
  assert.equal(result.override, 'priority-list');
  assert.ok(matchPriorityOverride('Acme', priorityCompanies));
});
