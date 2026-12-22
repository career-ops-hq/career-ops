// tests/gemini-context.test.mjs — GEMINI.md sends Gemini CLI to AGENTS.md (#9839).
//
// Gemini CLI loads only GEMINI.md by default, so without this line a session
// there never sees the project instructions. test-all.mjs checks the other half:
// no `@AGENTS.md` import, because Antigravity loads both files (#1164).

import { readFileSync } from 'fs';
import { join } from 'path';
import { fail, pass, ROOT } from './helpers.mjs';

console.log('\nGEMINI.md sends Gemini CLI to AGENTS.md (#9839)');

// Both conditions count: with them swapped, Gemini CLI skips AGENTS.md and
// Antigravity reads it twice.
const geminiContext = readFileSync(join(ROOT, 'GEMINI.md'), 'utf-8');
if (/^If `AGENTS\.md` is already in your context, ignore this file\.[^]*^If it is not,[^]*Read `AGENTS\.md`[^.]* in full/m.test(geminiContext)) {
  pass('GEMINI.md tells an agent without AGENTS.md in context to read it in full');
} else {
  fail('GEMINI.md does not tell an agent without AGENTS.md in context to read it, and Gemini CLI does not load it by default');
}
