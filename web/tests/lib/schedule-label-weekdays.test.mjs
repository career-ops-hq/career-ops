import assert from "node:assert/strict";
import test from "node:test";
import { scheduleWeekdaysLabel } from "../../src/lib/schedule-label.mjs";

test("repeated weekday entries label the unique days, not every day", () => {
  assert.equal(scheduleWeekdaysLabel([1, 1, 1, 1, 1, 1, 1]), "Mon");
  assert.equal(scheduleWeekdaysLabel([0, 6, 0, 6, 0, 6, 0]), "Weekends");
  assert.equal(scheduleWeekdaysLabel([1, 1, 2, 2, 3, 3, 4, 4]), "Mon, Tue, Wed, Thu");
});

test("all seven days and absent lists still read as every day", () => {
  assert.equal(scheduleWeekdaysLabel([0, 1, 2, 3, 4, 5, 6]), "");
  assert.equal(scheduleWeekdaysLabel([]), "");
  assert.equal(scheduleWeekdaysLabel(undefined), "");
});

test("weekday ranges keep their labels", () => {
  assert.equal(scheduleWeekdaysLabel([1, 2, 3, 4, 5]), "Mon-Fri");
  assert.equal(scheduleWeekdaysLabel([0, 6]), "Weekends");
  assert.equal(scheduleWeekdaysLabel([2]), "Tue");
});
