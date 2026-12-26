// tests/market-el-rules.test.mjs: the Greek market set (modes/el/) keeps the
// rules that make a Greek posting read correctly.
//
// Each assertion pins a rule whose loss would silently produce a wrong
// evaluation for a Greek posting:
//
//   - Greek monthly pay is paid 14 times a year (Christmas and Easter bonuses,
//     leave allowance); scoring a monthly figure on a 12-salary basis
//     understates every offer.
//   - Greek pay is often discussed net per month while contracts state gross;
//     converting one into the other from memory invents a figure.
//   - The set runs on top of modes/_shared.md and changes no workflow rule.
//     The router layers market files on the English canon (#6728); the rule
//     covers entry points that load a market file on its own.
//   - The market follows the hiring entity, not the posting language.
//   - Thresholds and rates change (minimum wage, EFKA contributions, tax), so
//     no euro amount or percentage rate is written into the mode files: the
//     agent verifies figures at runtime. Same rule as modes/at/.
//
// Run:  node --test tests/market-el-rules.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const EL = join(ROOT, 'modes', 'el');
const read = (name) => readFileSync(join(EL, name), 'utf-8').replace(/\r\n/g, '\n');
const shared = read('_shared.md');

test('modes/el/_shared.md layers on modes/_shared.md and defers on workflow', () => {
  assert.match(shared, /\*\*ΚΑΝΟΝΑΣ: Το `modes\/_shared\.md` διαβάζεται ολόκληρο πριν από αυτό το αρχείο\.\*\*/);
  assert.match(shared, /ισχύει ο αγγλικός κανόνας/);
});

test('the market is decided by the hiring entity, not the posting language', () => {
  assert.match(shared, /Κρίνε από τον εργοδότη που προσλαμβάνει, ποτέ από τη γλώσσα της αγγελίας/);
});

test('monthly pay is annualised on 14 salaries, never an annual figure', () => {
  assert.match(shared, /μηνιαίος μικτός × 14/);
  assert.match(shared, /Ποτέ μην πολλαπλασιάσεις ετήσιο ποσό/);
  assert.match(read('angelia.md'), /μηνιαίος μικτός × 14/, 'Block D must apply the × 14 basis');
});

test('gross and net are labelled and never converted from memory', () => {
  assert.match(shared, /\*\*μικτό ή καθαρό\*\*/);
  assert.match(shared, /Ποτέ μη μετατρέπεις καθαρά σε μικτά ή αντίστροφα από μνήμης/);
});

test('figures that change are verified at runtime, with source and date', () => {
  assert.match(shared, /Μη γράφεις ποτέ από μνήμης τρέχοντα ποσά, συντελεστές ή όρια/);
  assert.match(shared, /Γράψε ποια πηγή και ποια ημερομηνία χρησιμοποίησες/);
});

test('personal form fields are answered from the profile only', () => {
  assert.match(shared, /Στρατιωτικές υποχρεώσεις:\*\*[^\n]*ποτέ μην το υποθέτεις/);
  assert.match(shared, /ΑΦΜ και ΑΜΚΑ:\*\*[^\n]*Μην τα συμπληρώνεις ποτέ από εικασία/);
});

test('the evaluation mode runs the canonical oferta.md and keeps the English report contract', () => {
  const evaluation = read('angelia.md');
  assert.match(evaluation.split('\n', 1)[0], /A[-‐-―]H/, 'title line must name A-H so the web resolver finds it');
  assert.match(evaluation, /Η διαδικασία είναι η κανονική του `modes\/oferta\.md`/);
  for (const label of ['**Date:**', '**URL:**', '**Archetype:**', '**Score:**', '**Legitimacy:**', '**PDF:**']) {
    assert.ok(evaluation.includes(label), `report header lost ${label}`);
  }
  assert.match(evaluation, /^\*\*Απόφαση:\*\* \{Υποβολή αίτησης \| Εξέταση \| Πρώτα έρευνα \| Χωρίς αίτηση\}$/m);
});

test('pipeline.md keeps the section headings the scripts read', () => {
  const pipeline = read('pipeline.md');
  assert.match(pipeline, /^## Pending$/m);
  assert.match(pipeline, /^## Processed$/m);
});

test('no euro amounts or percentage rates are hardcoded in the Greek mode files', () => {
  // A literal amount or rate here would go stale with the next minimum-wage
  // decision, contribution change or tax reform. Placeholders like {ποσό} are fine.
  for (const name of readdirSync(EL).filter((f) => f.endsWith('.md'))) {
    const hits = read(name).match(/€\s?\d|\d[\d.,]*\s?(?:€|EUR\b|ευρώ|%|percent\b|τοις εκατό)/g) ?? [];
    assert.deepEqual(hits, [], `modes/el/${name} hardcodes an amount or rate: ${hits.join(', ')}`);
  }
});
