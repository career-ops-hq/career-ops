// tests/gemini-context.test.mjs — GEMINI.md sends Gemini CLI to AGENTS.md (#9839).
//
// Gemini CLI loads only GEMINI.md by default, so without this line a session
// there never sees the project instructions. test-all.mjs checks the other half:
// no `@AGENTS.md` import, because Antigravity loads both files (#1164).

import { readFileSync } from 'fs';
import { join } from 'path';
import { fail, pass, ROOT } from './helpers.mjs';

console.log('\nGEMINI.md sends Gemini CLI to AGENTS.md (#9839)');

if (/Read `AGENTS\.md`[^.]* in full/.test(readFileSync(join(ROOT, 'GEMINI.md'), 'utf-8'))) {
  pass('GEMINI.md tells Gemini CLI to read AGENTS.md in full');
} else {
  fail('GEMINI.md does not tell Gemini CLI to read AGENTS.md, which Gemini CLI does not load by default');
}
