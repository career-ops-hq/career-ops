import test from 'node:test';
import assert from 'node:assert/strict';
import { parseShiftFields, shiftDealbreaker } from '../lib/shift-fields.mjs';

test('a posting that lists several shifts reads as rotating, not its first shift (#10691)', () => {
  for (const text of [
    'Shifts: 6am-2pm, 2pm-10pm, 10pm-6am',
    'Availability to work in shifts (09:00-17:00, 13:00-21:00)',
    'Shifts: 6am-2pm, 2pm-10pm',
    'Hours: 7am-3pm, 3pm-11pm',
  ]) {
    const r = parseShiftFields(text);
    assert.equal(r.shift_class, 'rotating', text);
    assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'hit', text);
  }
});

test('ranges that all fall in one class keep that class', () => {
  assert.equal(parseShiftFields('Hours: 7am-3pm, 8am-4pm').shift_class, 'day');
});

test('a split shift inside the working day keeps its day class', () => {
  const r = parseShiftFields('Work hours: 0700-1100 and 12pm-3pm');
  assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], ['day', '07:00', '11:00']);
  assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'clear');
});

test('operating-hour ranges are not counted as employee shifts (#10706)', () => {
  const r = parseShiftFields('Work hours: 7am-3pm. Store hours: 11am-11pm.');
  assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], ['day', '07:00', '15:00']);
  assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'clear');
});

test('a choice between listed shifts leaves the class unset (#10706)', () => {
  for (const text of [
    'Choose your shift: either 7am-3pm, or 3pm-11pm',
    'Shifts: 7am-3pm, 3pm-11pm or 11pm-7am',
  ]) {
    const r = parseShiftFields(text);
    assert.equal(r.shift_class, 'not stated', text);
    assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'not_stated', text);
  }
});


test('the open-position sentence keeps its shift and "is open" needs a place (#10706)', () => {
  const r = parseShiftFields('This position is open for the 3pm-11pm shift.');
  assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], ['evening', '15:00', '23:00']);
  assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'hit');
});

test('a choice in a later schedule does not erase the work schedule (#10706)', () => {
  const r = parseShiftFields('Work hours: 6am-2pm, 10pm-6am. Training schedule: 7am-3pm or 8am-4pm.');
  assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], ['rotating', '06:00', '14:00']);
  assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'hit');
});


test('weekday-labeled ranges stay one schedule and read as rotating (#10706)', () => {
  for (const text of [
    'Work hours: Monday 6am-2pm, Tuesday 10pm-6am',
    'Shifts: Mon-Thu 6am-2pm, Fri 10pm-6am',
    'Work hours: Mon-Fri 6am-2pm, Sat-Sun 10pm-6am',
    'Shifts: Tues 6am-2pm, Wed 2pm-10pm',
  ]) {
    const r = parseShiftFields(text);
    assert.equal(r.shift_class, 'rotating', text);
    assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'hit', text);
  }
});

test('weekday labels do not carry ranges past a sentence break or another label (#10706)', () => {
  for (const text of [
    'Work hours: Monday 6am-2pm. Training schedule: Tuesday 10pm-6am',
    'Shifts: 6am-2pm\n10pm-6am shifts',
    'Shifts: Monday 6am-2pm\nShifts: Tuesday 10pm-6am',
  ]) {
    const r = parseShiftFields(text);
    assert.equal(r.shift_class, 'day', text);
    assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'clear', text);
  }
});
