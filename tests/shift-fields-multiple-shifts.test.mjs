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


test('list layouts keep mixed ranges in one schedule (#10706)', () => {
  for (const text of [
    'Shifts: 6am-2pm,\n10pm-6am shifts',
    'Shifts: 6am - 2pm | 2pm - 10pm | 10pm - 6am',
    'Shifts: 6am-2pm (Mon-Fri), 10pm-6am (Sat)',
    'Shifts: 1st 6am-2pm, 2nd 2pm-10pm',
    'Shifts: 6am-2pm; 2pm-10pm; 10pm-6am',
  ]) {
    const r = parseShiftFields(text);
    assert.equal(r.shift_class, 'rotating', text);
    assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'hit', text);
  }
});

test('employee status hours are not discarded as operating hours (#10706)', () => {
  const cases = [
    ['On-site hours: 9am-5pm', 'day', '09:00', '17:00', 'clear'],
    ['Job site hours: 7am-3pm', 'day', '07:00', '15:00', 'clear'],
    ['Warehouse hours: 10pm-6am', 'night', '22:00', '06:00', 'hit'],
    ['Our warehouse is open for the 10pm-6am shift.', 'night', '22:00', '06:00', 'hit'],
    ['You will work during store hours: 3pm-11pm', 'evening', '15:00', '23:00', 'hit'],
  ];
  for (const [text, cls, start, end, state] of cases) {
    const r = parseShiftFields(text);
    assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], [cls, start, end], text);
    assert.equal(shiftDealbreaker(['1st shift only'], r).state, state, text);
  }
  assert.equal(parseShiftFields('Store hours: 11am-11pm').shift_class, 'not stated');
});

test('operating-hours context covers its list and resets at a new label (#10706)', () => {
  const store = parseShiftFields('Store hours: Mon-Fri 9am-9pm, Sat 10am-6pm');
  assert.deepEqual([store.shift_class, store.shift_start, store.shift_end], ['not stated', null, null]);
  assert.equal(shiftDealbreaker(['1st shift only'], store).state, 'not_stated');
  const work = parseShiftFields('We are open 9am-9pm Mon-Fri, 10am-6pm Sat. Work hours: 10pm-6am');
  assert.deepEqual([work.shift_class, work.shift_start, work.shift_end], ['night', '22:00', '06:00']);
  assert.equal(shiftDealbreaker(['1st shift only'], work).state, 'hit');
});

test('weekday-labeled ranges joined by "or" are a choice, not a rotation (#10706)', () => {
  for (const text of [
    'Work hours: Monday 6am-2pm or Tuesday 10pm-6am',
    'Shifts: Mon-Fri 7am-3pm or Sat-Sun 3pm-11pm',
  ]) {
    const r = parseShiftFields(text);
    assert.equal(r.shift_class, 'not stated', text);
    assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'not_stated', text);
  }
});

test('a split day ending after 18:00 stays a day shift (#10706)', () => {
  for (const text of [
    'Work hours: 9am-1pm and 2pm-6:30pm',
    'Work hours: 8am-12pm and 1pm-7pm',
  ]) {
    const r = parseShiftFields(text);
    assert.equal(r.shift_class, 'day', text);
    assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'clear', text);
  }
});

test('employee-work wording only overrides operating hours for the ranges it covers (#10706)', () => {
  const r = parseShiftFields('Store hours: 9am-9pm, you will work 10pm-6am');
  assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], ['night', '22:00', '06:00']);
  assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'hit');
  const work = parseShiftFields('You will work during store hours: 3pm-11pm');
  assert.deepEqual([work.shift_class, work.shift_start, work.shift_end], ['evening', '15:00', '23:00']);
  assert.equal(shiftDealbreaker(['1st shift only'], work).state, 'hit');
});

test('different-day ranges are not a split shift on one day (#10706)', () => {
  const r = parseShiftFields('Work hours: Monday 6am-2pm, Tuesday 3pm-11pm');
  assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], ['rotating', '06:00', '14:00']);
  assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'hit');
  const same = parseShiftFields('Work hours: Monday 9am-1pm and Monday 2pm-6:30pm');
  assert.equal(same.shift_class, 'day');
  assert.equal(shiftDealbreaker(['1st shift only'], same).state, 'clear');
  const plain = parseShiftFields('Work hours: 9am-1pm and 2pm-6:30pm');
  assert.equal(plain.shift_class, 'day');
  assert.equal(shiftDealbreaker(['1st shift only'], plain).state, 'clear');
});

test('repeated separators before an unknown label stay linear (#10706)', () => {
  const text = (n) => `Shifts: 6am-2pm${', '.repeat(n)}Training schedule: 10pm-6am`;
  const timeRun = (n) => {
    const started = performance.now();
    parseShiftFields(text(n));
    return performance.now() - started;
  };
  timeRun(6);
  const small = Math.max(timeRun(12), 1);
  const large = timeRun(48);
  assert.ok(large < 1000 || large / small < 40, `scaled superlinearly: ${Math.round(small)} ms -> ${Math.round(large)} ms`);
  assert.equal(parseShiftFields(text(24)).shift_class, 'day');
});

test('equivalent weekday labels count as the same day set (#10706)', () => {
  for (const text of [
    'Work hours: Weekdays 9am-1pm and Mon-Fri 2pm-6:30pm',
    'Work hours: Weekends 9am-1pm and Sat-Sun 2pm-6:30pm',
  ]) {
    const r = parseShiftFields(text);
    assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], ['day', '09:00', '13:00'], text);
    assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'clear', text);
  }
});

test('employee-work wording carries into a parenthesized store-hours range (#10706)', () => {
  const r = parseShiftFields('You will work (during store hours: 3pm-11pm)');
  assert.deepEqual([r.shift_class, r.shift_start, r.shift_end], ['evening', '15:00', '23:00']);
  assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'hit');
});

test('weekday ranges that wrap past Sunday cover the whole range (#10706)', () => {
  const full = parseShiftFields('Work hours: Sun-Sat 6am-2pm, Sat-Sun 3pm-11pm');
  assert.deepEqual([full.shift_class, full.shift_start, full.shift_end], ['rotating', '06:00', '14:00']);
  assert.equal(shiftDealbreaker(['1st shift only'], full).state, 'hit');
  const wrap = parseShiftFields('Work hours: Fri-Mon 6am-2pm, Sat-Sun 3pm-11pm');
  assert.equal(wrap.shift_class, 'rotating');
  assert.equal(shiftDealbreaker(['1st shift only'], wrap).state, 'hit');
});

test('comma-separated day options joined by "or" are a choice, not a rotation (#10706)', () => {
  for (const text of [
    'Work hours: 9am-5pm, Monday to Friday, or 10pm-6am',
    'Shifts: 6am-2pm, weekdays, or 2pm-10pm, weekends',
  ]) {
    const r = parseShiftFields(text);
    assert.equal(r.shift_class, 'not stated', text);
    assert.equal(shiftDealbreaker(['1st shift only'], r).state, 'not_stated', text);
  }
});
