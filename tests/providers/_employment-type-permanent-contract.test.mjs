// A label that calls the contract permanent ("Permanent contract", Dutch "Vast
// contract") states the term of an employee's agreement. It is not the
// contractor arrangement `contract` stands for, so it reads like "Permanent"
// alone: no type. The labels are written for this test from usual job-board
// wording; they are not copied from live postings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEmploymentType } from '../../providers/_employment-type.mjs';
import { buildEmploymentTypeFilter } from '../../scan.mjs';

test('a permanent contract is not a contractor arrangement', () => {
  for (const label of [
    'Permanent contract',
    'Permanent contracts',
    'permanent_contract',
    'PermanentContract',
    'Permanent employment contract',
    'Indefinite contract',
    'Open-ended contract',
    'Unlimited contract',
    // Dutch: "vast" is permanent, "onbepaalde tijd" an indefinite term.
    'Vast contract',
    'Contract voor onbepaalde tijd',
  ]) {
    assert.equal(normalizeEmploymentType(label), undefined, label);
  }
});

test('the hours stated next to a permanent contract still read', () => {
  assert.equal(normalizeEmploymentType('Full-time, permanent contract'), 'full_time');
  assert.equal(normalizeEmploymentType('Permanent contract (part-time)'), 'part_time');
  assert.equal(normalizeEmploymentType(['Permanent contract', 'Full-time']), 'full_time');
  assert.equal(normalizeEmploymentType('Vast contract, voltijd'), 'full_time');
});

test('contract still reads where the label does not call it permanent', () => {
  for (const label of ['Contract', 'Full-time Contract', 'Long-term contract', 'Contract to permanent']) {
    assert.equal(normalizeEmploymentType(label), 'contract', label);
  }
  // Two types offered side by side are two labels, not one phrase.
  assert.equal(normalizeEmploymentType('Permanent / Contract'), 'contract');
  assert.equal(normalizeEmploymentType('Permanent, Contract'), 'contract');
  assert.equal(normalizeEmploymentType(['Permanent', 'Contract']), 'contract');
  // A contract the label says is not permanent is still a contract.
  assert.equal(normalizeEmploymentType('Non-permanent contract'), 'contract');
  // The fixed-term contracts keep their own type.
  assert.equal(normalizeEmploymentType('Fixed-term contract'), 'temporary');
  assert.equal(normalizeEmploymentType('Contract voor bepaalde tijd'), 'temporary');
  assert.equal(normalizeEmploymentType('Tijdelijk contract'), 'temporary');
});

test('employment_type_filter treats a permanent contract as an unknown type', () => {
  const noContracts = buildEmploymentTypeFilter({ allow: ['full_time', 'part_time'] });
  assert.equal(noContracts('Permanent contract'), true, 'a permanent job is not dropped as a contract role');
  const contractsOnly = buildEmploymentTypeFilter({ allow: ['contract'], include_unknown: false });
  assert.equal(contractsOnly('Permanent contract'), false, 'a permanent job is not kept as a contract role');
  assert.equal(contractsOnly('Contract'), true);
});
