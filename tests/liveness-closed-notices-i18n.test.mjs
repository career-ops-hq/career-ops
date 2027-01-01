// tests/liveness-closed-notices-i18n.test.mjs: closed-posting notices in German,
// Spanish, Portuguese, Italian, Dutch, Russian, Japanese and Chinese, "This
// posting is closed", and a labelled closing date that has passed.
//
// Run:  node --test tests/liveness-closed-notices-i18n.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLiveness } from '../liveness-core.mjs';

const URL = 'https://example.com/jobs/1';
const NOW = new Date('2026-12-02T12:00:00Z');
const PAD = 'Senior engineer. We build things for customers. '.repeat(10);
const classify = (bodyText, applyControls = []) =>
  classifyLiveness({ status: 200, requestedUrl: URL, finalUrl: URL, bodyText, applyControls, now: NOW });

test('closed-posting notices in eight more languages read as expired', () => {
  const notices = [
    'This posting is closed',
    'This posting is no longer available',
    'Diese Stellenanzeige ist leider nicht mehr verfügbar',
    'Die Stelle wurde bereits besetzt',
    'Diese Stelle ist bereits besetzt.',
    'Esta oferta de empleo ya no está disponible',
    'Esta vacante ha sido cubierta',
    'Esta vaga não está mais disponível',
    'Esta vaga foi encerrada',
    'Questa offerta di lavoro non è più disponibile',
    'Questo annuncio non è più online',
    'Deze vacature is niet meer beschikbaar',
    'Deze vacature is vervuld',
    'Данная вакансия закрыта',
    'Эта вакансия в архиве',
    'この求人は掲載を終了しました',
    '募集は終了しました',
    '该职位已下线',
    '本职位已关闭',
    '該職位已下架',
  ];
  for (const notice of notices) {
    const v = classify(`${PAD}\n${notice}\n`, ['Apply now']);
    assert.equal(v.result, 'expired', notice);
    assert.equal(v.code, 'expired_body', notice);
  }
});

test('copy that only talks about a closure, or a card badge, is not a closure', () => {
  const copy = [
    'Diese Stelle ist nicht mehr besetzt und wird neu ausgeschrieben.',
    'Wenn diese Stelle besetzt ist, informieren wir Sie.',
    'Ist diese Stelle bereits besetzt?',
    'Ob diese Stelle besetzt ist, erfahren Sie hier.',
    'Sollte diese Stelle besetzt sein, melden wir uns.',
    'Sobald die Stelle besetzt ist, schließen wir die Anzeige.',
    'Cuando esta vacante ha sido cubierta te avisamos',
    'Quando questa posizione è chiusa ti avvisiamo',
    'Zodra deze vacature vervuld is, nemen we contact op',
    'Пока эта вакансия закрыта не пишите',
    'Ofertas cerradas',
    'Vagas encerradas',
    'Once this posting is closed we will email you',
    'This posting is closed-loop control of the platform',
  ];
  for (const line of copy) {
    assert.notEqual(classify(`${PAD}\n${line}\n`, ['Apply now']).result, 'expired', line);
  }
});

test('a labelled closing date in the past reads as expired', () => {
  for (const line of [
    'Closing date: 06/10/2026',
    'Deadline: 10.06.2026',
    'Closing date: 10 June 2026',
    'Application deadline: June 10, 2026',
    'Apply by 2026-06-10',
    'Closing date: 30/11/2026',
    // The day after the closing date is the first day it reads as passed (NOW is 2 December).
    'Closing date: 01/12/2026',
    'Bewerbungsfrist: 10.06.2026',
    // The posting's own date still closes it when a related-jobs block follows.
    'Closing date: 10 June 2026\nSimilar jobs',
  ]) {
    const v = classify(`${PAD}\n${line}\n`);
    assert.equal(v.result, 'expired', line);
    assert.equal(v.code, 'deadline_passed', line);
    // A live Apply control keeps the posting active: the labelled deadline is
    // read below the apply-control check (#8339).
    assert.equal(classify(`${PAD}\n${line}\n`, ['Apply now']).result, 'active', line);
  }
});

test('a deadline that is today, ahead, ambiguous, impossible or repeated is not read as passed', () => {
  for (const line of [
    'Closing date: 15/12/2026',
    'Closing date: 06/12/2026', // 6 December or June 12: not both past
    'Closing date: 02/12/2026',
    'Closing date: 31/02/2026',
    'Closing date: 10 June 2026\nClosing date: 12 June 2026',
    'the deadline for relocation 10.06.2026',
    // A project's own milestone is not the application window (CodeRabbit on
    // #8339): only an unqualified "deadline" label closes the posting.
    'Project deadline: 10.06.2026',
    'Project deadline: 10 June 2026',
    'Submission deadline: 10.06.2026',
    'Milestone deadline: 2026-06-10',
    // A date inside a related-jobs block belongs to another job's card.
    'Similar jobs\nClosing date: 10 June 2026',
    'You might also like\nClosing date: 10.06.2026',
    'Other jobs at Acme\nClosing date: 10 June 2026',
    'Jobs similar to this\nClosing date: 10 June 2026',
    'Similar roles (4):\nClosing date: 10 June 2026',
  ]) {
    assert.equal(classify(`${PAD}\n${line}\n`, ['Apply now']).result, 'active', line);
    // An Apply control returns before the deadline parser runs, so every case
    // is asserted again on the read that reaches it: controls read, none found
    // (CodeRabbit on #8339).
    assert.notEqual(classify(`${PAD}\n${line}\n`, []).result, 'expired', line);
  }
});

test('conditional and channel-qualified copies are not closures', () => {
  for (const line of [
    'Si esta oferta no está disponible, te mostramos ofertas similares',
    'Si ce poste n\'est plus disponible, consultez nos autres offres',
    'この求人は終了しましたら、メールでお知らせします',
    'This posting is no longer accepting applications via email',
    'This posting is no longer accepting applications through staffing agencies',
    'This requisition is no longer available on this site',
  ]) {
    assert.notEqual(classify(`${PAD}\n${line}\n`, ['Apply now']).result, 'expired', line);
  }
});

test('the Japanese closure notice matches a dakuten kana noun and adverb', () => {
  for (const line of [
    'このポジションは終了しました',
    'このポジションは受付終了いたしました',
    'このポジションは募集を終了しました',
    'この求人はすでに終了しました',
  ]) {
    const v = classify(`${PAD}\n${line}\n`, ['Apply now']);
    assert.equal(v.result, 'expired', line);
    assert.equal(v.code, 'expired_body', line);
  }
});

test('Japanese closure notices ignore related rails, questions and earlier cycles (CodeRabbit on #8339)', () => {
  for (const line of [
    '関連求人\nこのポジションは募集を終了しました',
    '類似求人 (3):\nこの求人は募集を終了しました',
    'この求人は募集を終了しましたか？',
    'この求人は募集を終了しましたか?',
    '昨年の募集は終了しました',
    '前回の求人は募集を終了しました',
    `${new Date().getFullYear() - 1}年の募集は終了しました`,
    // A notice from any earlier cycle is history, not this posting's closure:
    // the guard used to start at 2000 (#8339).
    '1999年の募集は終了しました',
    '2019年の募集は終了しました',
    '1999年度の募集は終了しました',
  ]) {
    assert.notEqual(classify(`${PAD}\n${line}\n`, ['Apply now']).result, 'expired', line);
  }
  for (const line of [
    'この求人は募集を終了しましたから、ご注意ください',
    'この求人は募集を終了しましたが、他の求人をご覧ください。',
    `${new Date().getFullYear()}年の募集は終了しました`,
    // A future cycle's notice closes this posting: the page advertises that
    // recruitment, so the guard reads only years before this one as history.
    `${new Date().getFullYear() + 1}年の募集は終了しました`,
    `${new Date().getFullYear() + 1}年度の募集は終了しました`,
    'このポジションは募集を終了しました',
  ]) {
    assert.equal(classify(`${PAD}\n${line}\n`, ['Apply now']).result, 'expired', line);
  }
});
