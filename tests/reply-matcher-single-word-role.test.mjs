// tests/reply-matcher-single-word-role.test.mjs: with two applications at one
// company, one ordinary word that is also in a job title ("data" in "manage
// your data in your account") does not say which application a reply is about.
//
// Run:  node --test tests/reply-matcher-single-word-role.test.mjs

import assert from 'node:assert/strict';
import test from 'node:test';
import { matchCandidates } from '../reply-matcher.mjs';

const row = (num, role, extra = {}) => ({ num, company: 'Acme', role, status: 'Applied', date: '2026-08-01', notes: '', ...extra });
const APPS = [row(1, 'Data Analyst'), row(2, 'Support Engineer')];
const REJECTION = 'Thank you for applying to Acme. We will not be moving forward with your application.';
const match = (mail, apps = APPS) => matchCandidates([{
  message_id: 'm', from: 'Talent <talent@mail.example>', subject: 'Your application',
  body_snippet: REJECTION, received_at: '2026-08-20', signal: 'rejection', ...mail,
}], apps)[0];

const assertAmbiguous = (result, label) => {
  assert.equal(result.application_num, null, label);
  assert.equal(result.application_nums, undefined, label);
  assert.equal(result.confidence, 'low', label);
  assert.deepEqual(result.signals, ['ambiguous-match'], label);
};

test('a stray title word in the body does not pick one of two applications', () => {
  for (const footer of [
    'You can manage your data in your account.',
    'Questions? Visit our support page.',
    'Visit our support page to manage your data.',
  ]) assertAmbiguous(match({ body_snippet: `${REJECTION} ${footer}` }), footer);
});

test('a reply with no title word is still a company-wide rejection', () => {
  const result = match({ body_snippet: `${REJECTION} Have a nice weekend.` });
  assert.deepEqual(result.application_nums, [1, 2]);
  assert.deepEqual(result.signals, ['company-wide-rejection']);
});

test('a full title in the subject wins over a stray word of the other title', () => {
  const result = match({ subject: 'Acme: Support Engineer', body_snippet: `${REJECTION} You can manage your data in your account.` });
  assert.equal(result.application_num, 2);
  assert.equal(result.confidence, 'high');
  assert.ok(result.signals.includes('role-title'));
});

test('a full title in the subject wins over a word it shares with the other title', () => {
  for (const [first, second, subject] of [
    ['Data Engineer', 'Data Analyst', 'Your Data Analyst application'],
    ['Backend Engineer', 'Support Engineer', 'Acme: Support Engineer'],
  ]) {
    assert.equal(match({ subject }, [row(1, first), row(2, second)]).application_num, 2, subject);
  }
});

test('a full title in the body picks its application only when no word of the other title is there', () => {
  const named = match({ body_snippet: 'Your application to Acme for Support Engineer was not successful.' });
  assert.equal(named.application_num, 2);
  assert.equal(named.confidence, 'high');
  // The full title can be the job the mail is not about.
  const apps = [row(1, 'Senior Backend Engineer'), row(2, 'Product Designer')];
  for (const body_snippet of [
    `${REJECTION} It was for the Backend position. Other openings: Product Designer.`,
    'Your application for Product Designer at Acme is still under review. We will not move forward with you for the Backend position.',
  ]) assertAmbiguous(match({ body_snippet }, apps), body_snippet);
  assertAmbiguous(match({ body_snippet: 'Your application to Acme for Support Engineer was not successful. You can manage your data in your account.' }));
  assertAmbiguous(match({ subject: 'Acme Analyst application', body_snippet: `${REJECTION} We still hire a Support Engineer.` }));
  // A word that both titles share is a word of the other title too.
  assertAmbiguous(match({ body_snippet: 'Your application to Acme for Data Analyst was not successful.' }, [row(1, 'Data Engineer'), row(2, 'Data Analyst')]));
});

test('a title in the subject counts as whole words only', () => {
  // "Visit support" holds "IT Support" once the spaces are gone.
  const it = [row(1, 'Data Analyst'), row(2, 'IT Support')];
  assertAmbiguous(match({ subject: 'Visit support', body_snippet: `${REJECTION} Manage your data.` }, it));
  // A sender's own title.
  assertAmbiguous(match({ from: 'Jo Doe, Support Engineer <jo@mail.example>', body_snippet: `${REJECTION} Manage your data.` }));
});

test('two title words in a row count like the title', () => {
  const apps = [row(1, 'PY01_Senior Backend Engineer'), row(2, 'Head of Growth, EMEA'), row(3, 'Data Analyst')];
  const backend = match({ body_snippet: 'Thank you for applying to Acme as Backend\nEngineer.Unfortunately we chose someone else.' }, apps);
  assert.equal(backend.application_num, 1);
  assert.equal(backend.confidence, 'high');
  const growth = match({ body_snippet: 'Thank you for applying to Acme as Head of Growth.' }, apps);
  assert.equal(growth.application_num, 2);
  const frontEnd = match({ body_snippet: `${REJECTION} It was for the Front End role.` }, [row(1, 'Front-end Developer'), apps[2]]);
  assert.equal(frontEnd.application_num, 1);
  // "Head of" alone is no title: anyone's signature can hold it.
  assertAmbiguous(match({ body_snippet: `${REJECTION} Jo Doe, Head of Talent` }, apps));
  // Two title words apart from each other are two stray words.
  assertAmbiguous(match({ body_snippet: `${REJECTION} Our engineer team keeps its backend open.` }, apps));
});

test('two title words in a row count whatever punctuation the title has', () => {
  const body_snippet = 'We will not be moving forward with your application to Acme for Data Analyst.';
  for (const title of ['Senior-Data Analyst', 'Senior–Data Analyst', 'Senior—Data Analyst', 'Senior,Data Analyst', 'Sr.Data Analyst', 'BI&Data Analyst', 'Senior|Data Analyst']) {
    const result = match({ body_snippet }, [row(1, title), row(2, 'Product Designer')]);
    assert.equal(result.application_num, 1, title);
    assert.equal(result.confidence, 'high', title);
  }
  // One letter of an abbreviation or after an apostrophe is no word of the title.
  for (const [title, footer] of [
    ["Women's Support Worker", "Visit Acme's support page."],
    ['U.S. Support Engineer', "Visit Acme's support page."],
    ['I.T. Support Specialist', "We don't support replies to this address."],
    ['FP&A Manager', 'If a role opens, a manager will contact you.'],
    ['M&A Support Analyst', 'Open a support ticket.'],
  ]) assertAmbiguous(match({ body_snippet: `${REJECTION} ${footer}` }, [row(1, title), row(2, 'Product Designer')]), title);
});

test('a lone word of one title keeps a weaker sign of the other from winning', () => {
  const customer = [row(1, 'Data Analyst'), row(2, 'Customer Support Engineer')];
  const position = 'We will not be moving forward with your application for the Analyst position.';
  assertAmbiguous(match({ subject: 'Message from Acme Support', body_snippet: position }));
  assertAmbiguous(match({ subject: 'Your application to Acme', body_snippet: `${position} Questions? Contact customer support.` }, customer));
  assertAmbiguous(match({ subject: 'Acme Analyst application', body_snippet: 'Not successful. Contact customer support.' }, customer));
});

test('a title that is one word is named in full by that word', () => {
  const apps = [row(1, 'Paralegal'), row(2, 'Support Engineer')];
  const body_snippet = `${REJECTION} It was for the Paralegal position.`;
  assert.equal(match({ body_snippet }, apps).application_num, 1);
  assertAmbiguous(match({ subject: 'Message from Acme Support', body_snippet }, apps));
});

test('a long unbroken string in the mail does not slow the match down', () => {
  const apps = Array.from({ length: 20 }, (_, i) => row(i + 1, 'Senior Data Analyst, Growth'));
  const started = performance.now();
  assertAmbiguous(match({ body_snippet: `${REJECTION} Manage your data. ${'a'.repeat(50000)}` }, apps));
  const ms = performance.now() - started;
  assert.ok(ms < 5000, `took ${Math.round(ms)} ms`);
});

test('one title word in the subject still picks the application, without high confidence of its own', () => {
  const apps = [row(1, 'Backend Engineer'), row(2, 'Product Designer')];
  const result = match({ subject: 'Acme Backend application', body_snippet: 'Thank you for your time.', signal: undefined }, apps);
  assert.equal(result.application_num, 1);
  assert.equal(result.confidence, 'medium');
  assert.ok(result.signals.includes('role-title'));
  // A word of both titles picks neither.
  assertAmbiguous(match({ subject: 'Acme Data application' }, [row(1, 'Data Analyst'), row(2, 'Data Engineer')]));
});

test('a title word in the company name or the sender picks no application', () => {
  const company = 'Acme Data';
  const apps = [row(1, 'Data Analyst', { company }), row(2, 'Support Engineer', { company })];
  assertAmbiguous(match({ subject: 'Your application to Acme Data', body_snippet: 'We will not be moving forward.' }, apps));
  assertAmbiguous(match({ from: 'Acme Support <support@acme.com>' }));
  // Two words of the title are the name of a department here.
  const customer = [row(1, 'Data Analyst'), row(2, 'Customer Support Engineer')];
  assertAmbiguous(match({ from: 'Acme Customer Support <jobs@mail.example>' }, customer));
  assertAmbiguous(match({ from: 'Acme <customer.support@mail.example>' }, customer));
});

test('a stray word does not choose between two companies either', () => {
  const apps = [row(1, 'Data Analyst'), row(2, 'Product Designer', { company: 'Globex' })];
  assertAmbiguous(match({ body_snippet: `${REJECTION} Acme is a Globex company. Manage your data.` }, apps));
});

test('a lone word still counts for a row whose company is only named across two fields', () => {
  const notes = 'jobs@acme.com';
  const apps = [row(1, 'Support Engineer', { company: 'Acme Data', notes }), row(2, 'Senior Backend Engineer', { notes })];
  assertAmbiguous(match({ from: 't@acme.com', subject: 'Acme Backend Engineer, Acme', body_snippet: 'Data: thanks. Contact support.' }, apps));
});

test('the only application at the company is still matched', () => {
  const result = match({ body_snippet: `${REJECTION} You can manage your data in your account.` }, [APPS[0]]);
  assert.equal(result.application_num, 1);
  assert.equal(result.confidence, 'high');
  // A stray word adds nothing to the company: medium, as without it.
  const quiet = match({ body_snippet: 'Thank you for applying to Acme. Manage your data.', signal: undefined }, [APPS[0]]);
  assert.equal(quiet.application_num, 1);
  assert.equal(quiet.confidence, 'medium');
});

test('a Chinese title behind a code keeps its match', () => {
  const apps = [row(1, 'PY01_python开发工程师'), row(2, 'Product Designer')];
  const result = match({ body_snippet: 'Acme 邀请您参加python开发工程师的面试', signal: 'interview_invite' }, apps);
  assert.equal(result.application_num, 1);
  assert.equal(result.confidence, 'high');
});

test('a stray title word in a script that puts spaces between words picks neither application', () => {
  for (const [first, second, body_snippet] of [
    // The footers say "personal data policy" and "software update notice".
    ['Аналитик данных', 'Инженер поддержки', 'Acme: мы не готовы продолжить. Политика обработки персональных данных.'],
    ['Αναλυτής δεδομένων', 'Μηχανικός υποστήριξης', 'Acme: δεν θα συνεχίσουμε. Πολιτική προστασίας προσωπικών δεδομένων.'],
    ['소프트웨어 엔지니어', '프로덕트 디자이너', 'Acme: 진행하지 않기로 했습니다. 소프트웨어 업데이트 안내.'],
    ['डेटा विश्लेषक', 'सहायता अभियंता', 'Acme: हम आपके आवेदन पर आगे नहीं बढ़ेंगे। व्यक्तिगत डेटा नीति।'],
  ]) assertAmbiguous(match({ body_snippet }, [row(1, first), row(2, second)]), first);
});

test('a Latin title word with punctuation inside it is one word too', () => {
  for (const [title, footer] of [
    ['Node.js Developer', 'Our site is built with Node.js.'],
    ["Women's Health Advisor", "Join the Acme women's network."],
  ]) assertAmbiguous(match({ body_snippet: `${REJECTION} ${footer}` }, [row(1, title), row(2, 'Support Engineer')]), title);
  const named = match({ body_snippet: `${REJECTION} It was for the Node.js Developer role.` }, [row(1, 'Senior Node.js Developer'), row(2, 'Support Engineer')]);
  assert.equal(named.application_num, 1);
  assert.equal(named.confidence, 'high');
});

test('a title in such a script is still named by all of it, by two words in a row, or by its only word', () => {
  const support = row(2, 'Инженер поддержки');
  for (const [title, body_snippet] of [
    ['Старший аналитик данных', 'Acme: по вакансии Старший аналитик данных мы не готовы продолжить.'],
    ['Старший аналитик данных', 'Acme: по вакансии «Аналитик данных» мы не готовы продолжить.'],
    ['Аналитик', 'Acme: по вакансии Аналитик мы не готовы продолжить.'],
  ]) {
    const result = match({ body_snippet }, [row(1, title), support]);
    assert.equal(result.application_num, 1, body_snippet);
    assert.equal(result.confidence, 'high', body_snippet);
  }
  // The other title, whole in the subject, wins over the stray word.
  const subject = match({ subject: 'Acme: Инженер поддержки', body_snippet: 'Acme: мы не готовы продолжить. Политика обработки персональных данных.' }, [row(1, 'Аналитик данных'), support]);
  assert.equal(subject.application_num, 2);
  assert.equal(subject.confidence, 'high');
});

test('a title word with an ending attached can be another word, so it stays one stray word', () => {
  // "Data 분석가" is a data analyst: 분석가 is not 분석 (analysis) with the particle 가.
  // That row is unclear before and after; it keeps a rule for endings from coming back.
  // So a real particle ("엔지니어로") is not looked for either.
  for (const [title, footer] of [
    ['Data 분석 엔지니어', 'Data 분석가 등 다른 포지션도 확인해 보세요.'],
    ['시니어 소프트웨어 엔지니어', '소프트웨어 엔지니어링 블로그를 구독하세요.'],
    ['시니어 소프트웨어 엔지니어', '소프트웨어 엔지니어로 지원해 주셔서 감사합니다.'],
  ]) assertAmbiguous(match({ body_snippet: `Acme: 진행하지 않기로 했습니다. ${footer}` }, [row(1, title), row(2, '프로덕트 디자이너')]), title);
});

test('a title behind a code in a script written without spaces keeps its match', () => {
  for (const [title, body_snippet] of [
    ['PY02_エンジニア', 'Acme: エンジニアの選考結果をお知らせします。'],
    ['TH01_วิศวกรซอฟต์แวร์', 'Acme: ผลการสมัครตำแหน่งวิศวกรซอฟต์แวร์ของคุณ'],
  ]) {
    const result = match({ body_snippet }, [row(1, title), row(2, 'Product Designer')]);
    assert.equal(result.application_num, 1, title);
    assert.equal(result.confidence, 'high', title);
  }
});
