// Location-banded pay ranges joined by a hyphen look-alike: the non-breaking
// hyphen (U+2011) word processors insert, the Unicode hyphen (U+2010), the
// small hyphen-minus (U+FE63) or the full-width hyphen-minus (U+FF0D).
// parseAmount() already reads the full set (tests/salary-range-unicode-hyphens.test.mjs);
// parsePayBands() normalized only U+2012..U+2015 and U+2212, so the same posting
// lost its per-location bands and salary-gap filed it as unparseable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homePlace, locationBanded, parsePayBands, pickPayBand } from '../lib/pay-bands.mjs';

const DASHES = ['‐', '‑', '﹣', '－'];
const hex = (c) => c.codePointAt(0).toString(16);

test('parsePayBands reads per-location bands joined by a hyphen look-alike', () => {
  for (const d of DASHES) {
    const bands = parsePayBands(`Springfield, IL: $150,000${d}$170,000; New York, NY: $180,000${d}$205,000`);
    assert.equal(bands.length, 2, `U+${hex(d)}`);
    assert.equal(bands[0].label, 'Springfield, IL');
    assert.equal(bands[1].label, 'New York, NY');
    assert.equal(locationBanded(bands), true);
  }
});

test('pickPayBand picks the home city band written with a non-breaking hyphen', () => {
  const bands = parsePayBands('Springfield, IL: $150,000‑$170,000; New York, NY: $180,000‑$205,000');
  assert.equal(locationBanded(bands), true);
  const pick = pickPayBand(bands, homePlace('New York, NY'));
  assert.ok(pick);
  assert.equal(pick.min, 180000);
  assert.equal(pick.max, 205000);
  assert.equal(pick.matchedBy, 'city');
});
