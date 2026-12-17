import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countDateRanges } from '../ats-payload.mjs';
import { auditAts, DEFAULT_MIN_SCORE, isPass } from '../verify-ats.mjs';

const phone = '+1 555 010 0199';
const email = 'test@example.invalid';
const named = 'Jan 2019 – Mar 2023';
const iso = '2019-01 – 2020-05';

function audit(dates, contact = email, lang = 'en') {
  return auditAts(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"></head>
    <body><div>${contact}</div><h2>Summary</h2><h2>Projects</h2><h2>Certifications</h2>
    <h2>Work Experience</h2>${dates}
    <p>${'Built and tested reporting tools for distributed teams. '.repeat(6)}</p>
    <h2>Education</h2><p>Engineering</p><h2>Skills</h2><p>Testing</p></body></html>`);
}

test('both warnings preserve the clean score, grade and default gate', () => {
  const clean = audit(named, `${email} | ${phone}`);
  assert.deepEqual(clean.issues, []);
  assert.equal(clean.score, 100);
  const result = audit(`<p>${named}</p><p>${iso}</p>`, `${email} | ☎ ${phone}`);
  assert.deepEqual(result.issues.map(i => i.id).sort(), ['contact-glyphs', 'date-format-consistency']);
  for (const issue of result.issues) {
    assert.equal(issue.severity, 'warning');
    assert.equal(issue.scope, 'content');
  }
  const message = result.issues.find(i => i.id === 'date-format-consistency').message;
  assert.match(message, /Mon YYYY/);
  assert.match(message, /YYYY-MM/);
  assert.equal(result.score, clean.score);
  assert.equal(result.grade, clean.grade);
  assert.ok(isPass(result, DEFAULT_MIN_SCORE));
});

test('quoted years and numeric months are distinct, and a missing email still fails', () => {
  const result = audit(`${named}<br>January &#39;19 &ndash; May ’20<br>06/2020 to Present`, phone);
  const message = result.issues.find(i => i.id === 'date-format-consistency').message;
  assert.match(message, /Mon 'YY/);
  assert.match(message, /MM\/YYYY/);
  assert.ok(result.issues.some(i => i.id === 'email-missing' && i.severity === 'critical'));
  assert.equal(isPass(result, DEFAULT_MIN_SCORE), false);
});

test('consistent ranges, single ranges and non-content dates stay quiet', () => {
  for (const dates of [
    `${named}, April 2023 through Present`, '2019 – 2023, 2024-current',
    `${iso}, 2021-01—2023-04`, "January '19 – May ’20, Jun '20 to Now",
    '06/2018 - 09/2020, 10/2020 - Present', 'January 2019 – 2020-05',
    'Market 2020 - 2021, 2022 - 2023',
    `${named}<script>${iso}</script><!-- ${iso} --><span title="${iso}">2024-01</span>`,
  ]) assert.ok(!audit(dates).issues.some(i => i.id === 'date-format-consistency'), dates);
});

test('the verifier accepts the payload parser\'s separators and open ends', () => {
  for (const range of ['2020 - Present', '2020 – Current', '2020 — Now', '2020 to Ongoing', '2020 until Date', '2020 through 2021']) {
    assert.equal(countDateRanges(range), 1, range);
    const result = audit(`${named}<br>${range}`);
    assert.ok(result.issues.some(i => i.id === 'date-format-consistency'), range);
  }
});

test('source wrapping keeps inline contacts together but rendered breaks separate them', () => {
  const wrapped = audit('', `<span>✉</span>\r\n  <a href="mailto:${email}">${email}</a>`);
  assert.deepEqual(wrapped, audit('', `<span>✉</span> <a href="mailto:${email}">${email}</a>`));
  assert.ok(wrapped.issues.some(i => i.id === 'contact-glyphs'));
  assert.ok(audit('', `☎\n${phone}`).issues.some(i => i.id === 'contact-glyphs'));
  for (const contact of [`✉<br>${email}`, `<div>✉</div><div>${email}</div>`]) {
    assert.ok(!audit('', contact).issues.some(i => i.id === 'contact-glyphs'));
  }
});

test('encoded whitespace stays inline while explicit breaks separate contacts', () => {
  const expected = audit('', `✉ ${email}`);
  assert.ok(expected.issues.some(i => i.id === 'contact-glyphs'));
  for (const space of ['&#10;', '&#x0D;', '&#13;&#10;']) {
    assert.deepEqual(audit('', `<span>✉</span>${space}<span>${email}</span>`), expected);
    assert.ok(!audit('', `✉${space}<br>${email}`).issues.some(i => i.id === 'contact-glyphs'));
  }
});

test('a year-like international phone number triggers only the contact advisory', () => {
  for (const number of ['+49 1234-5678', '+1&nbsp;2019-2023', '+358  1234-5678']) {
    const result = audit(named, `☎ ${number}`);
    assert.ok(result.issues.some(i => i.id === 'contact-glyphs'), number);
    assert.ok(!result.issues.some(i => i.id === 'date-format-consistency'), number);
  }
});

test('contact icons are local to visible contacts and reported once', () => {
  assert.ok(!audit('📍 Berlin 2020-01 - 2022-02').issues.some(i => i.id === 'contact-glyphs'));
  for (const contact of [`☎ ${phone}`, `<span>&#x2709;️</span> ${email}`, `📧 ${email}<br>📱 ${phone}`]) {
    const issues = audit('', contact).issues.filter(i => i.id === 'contact-glyphs');
    assert.equal(issues.length, 1);
    assert.ok(!issues[0].message.includes(email));
    assert.ok(!issues[0].message.includes(phone));
  }
  for (const [lang, label] of [['de', 'München • Straße'], ['zh', '北京 · 联系方式'], ['ar', 'العربية — بريد']]) {
    const result = audit('<p>📍 Projects</p>', `<span title="☎">${label}</span> | ${email}<br>✉ Newsletter`, lang);
    assert.ok(!result.issues.some(i => i.id === 'contact-glyphs'), lang);
  }
});
