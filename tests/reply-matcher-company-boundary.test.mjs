// tests/reply-matcher-company-boundary.test.mjs — what may count as a
// company-name signal when matching a reply to an application.
//
// `reply-matcher.mjs` shipped with no test file at all, and the company check
// is the load-bearing one: `isCompanyMatch` is worth 2 points, it is the
// corroboration that lets a PARTIAL role match count (#2671), and paired with a
// post-application keyword it raises the verdict to `high`. reply-watch then
// proposes tracker updates from that verdict.
//
// Two ways it fired on text that names no company at all:
//
//   1. `?` is the DOCUMENTED placeholder for an unknown end employer (#1596,
//      AGENTS.md). checkCompanyMatch opened with a bare `text.includes(company)`,
//      so any reply containing a question mark "matched" it — and replies ask
//      questions. Measured: a mail from an unrelated firm reading "Seriez-vous
//      disponible pour un interview ?" attached itself to the `?` row with
//      confidence `high`.
//   2. The length floor (`cNorm.length > 2`) guarded only the third, normalized
//      check. The two substring checks above it had none and no word boundary,
//      so company `HP` matched the word `PHP`.
//
// The fix must not cost the short names that are real: HP, 3M and IBM all have
// to keep matching when they appear as words.
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nreply-matcher.mjs — a company signal must name a company');

try {
  const { checkCompanyMatch, matchCandidates } = await import(
    pathToFileURL(join(ROOT, 'reply-matcher.mjs')).href
  );

  const check = (label, actual, expected) => {
    if (actual === expected) pass(label);
    else fail(`${label} => ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  };

  // ── 1. Placeholders are not names ──
  check('"?" does not match a question mark',
    checkCompanyMatch('Seriez-vous disponible pour un entretien ?', '?'), false);
  check('"?" does not match text without one',
    checkCompanyMatch('Merci de votre candidature.', '?'), false);
  // The tracker uses these same sentinels for "no data" in other columns, and a
  // hand-edited row can carry one in Company too.
  check('an em-dash placeholder does not match',
    checkCompanyMatch('Nous revenons vers vous — bonne journée', '—'), false);
  check('a hyphen placeholder does not match',
    checkCompanyMatch('Poste back-end senior', '-'), false);

  // ── 2. A short name needs a word boundary ──
  check('"HP" does not match inside "PHP"',
    checkCompanyMatch('Nous recherchons un profil PHP senior', 'HP'), false);
  check('"#" alone does not match "C#"',
    checkCompanyMatch('Poste en C# et .NET', '#'), false);

  // ── Guards: the short names that are real must keep working ──
  check('"HP" still matches when it stands as a word',
    checkCompanyMatch('Bonjour, HP Enterprise vous remercie', 'HP'), true);
  check('"3M" still matches',
    checkCompanyMatch('Votre candidature chez 3M a bien ete recue', '3M'), true);
  check('"IBM" still matches',
    checkCompanyMatch('IBM France — suite de votre candidature', 'IBM'), true);
  check('a normal company name still matches',
    checkCompanyMatch('Bonjour, suite a votre candidature chez Acme', 'Acme'), true);
  check('a normal company name still fails when absent',
    checkCompanyMatch('Rien a voir avec cette societe', 'Acme'), false);
  check('case-insensitive matching survives',
    checkCompanyMatch('bienvenue chez ACME corp', 'Acme'), true);

  for (const [company, word] of [
    ['Meta', 'metadata'],
    ['Snap', 'snapshot'],
    ['Apple', 'pineapple'],
    ['Stripe', 'striped'],
    ['Ramp', 'ramping'],
    ['Riva', 'Riva\u0301'],
  ]) {
    check(`"${company}" is refused inside "${word}"`,
      checkCompanyMatch(`Please review the ${word} today.`, company), false);
  }
  check('a possessive still counts as a company mention',
    checkCompanyMatch('A message from Meta’s team', 'Meta'), true);
  check('a spaced company name can match a compact spelling',
    checkCompanyMatch('Thanks for applying to Datadog!', 'Data Dog'), true);
  check('whitespace between company words can vary',
    checkCompanyMatch('Thanks for applying to Data\n  Dog!', 'Data Dog'), true);
  check('a compact spelling still needs a boundary on both sides',
    checkCompanyMatch('More like myDatadog today', 'Data Dog'), false);
  check('a partial word after a name separator does not match',
    checkCompanyMatch('More data dogfood arrived today', 'Data Dog'), false);
  check('whitespace within a single company word does not manufacture a match',
    checkCompanyMatch('Please send me task details', 'Meta'), false);
  check('a company with an internal capital can also be spelled with a space',
    checkCompanyMatch('Thanks for applying to North Star!', 'NorthStar'), true);
  check('the spaced spelling of an internally capitalized company retains both boundaries',
    checkCompanyMatch('From the North Startup team', 'NorthStar'), false);
  check('a spaced spelling also matches an uppercase tracker name',
    checkCompanyMatch('Thanks for applying to North Star!', 'NORTHSTAR'), true);
  check('the spaced spelling of an uppercase company retains both boundaries',
    checkCompanyMatch('From the North Startup team', 'NORTHSTAR'), false);
  const nestedCompanyReply = matchCandidates([{
    from: 'Alex Morgan <alex@provider.example>',
    subject: 'Interview invitation',
    body_snippet: 'This is the North Star team.',
  }], [
    { num: 7, company: 'NorthStar', role: 'Product Analyst' },
    { num: 8, company: 'Star', role: 'Accountant' },
  ])[0];
  check('a shorter company name inside a spaced spelling leaves the employer ambiguous',
    nestedCompanyReply?.signals.join(','), 'ambiguous-match');

  // ── 2b. Scripts with no word separators keep the substring path ──
  // A word boundary can never hold in CJK: every neighbouring character is a
  // letter, so requiring one refuses names that are plainly present. Two-
  // character company names are the norm there (腾讯 Tencent, 京東 JD), and this
  // file already carries normalizeChinese() for exactly that case — a short-name
  // early return must not skip it.
  check('a two-character Chinese name matches inside running text',
    checkCompanyMatch('我们是腾讯的招聘团队', '腾讯'), true);
  check('a two-character Japanese name matches after 株式会社',
    checkCompanyMatch('株式会社京東グループより', '京東'), true);
  check('the Chinese suffix normalisation still works',
    checkCompanyMatch('腾讯からのご連絡', '腾讯有限公司'), true);
  // Guard: a CJK name genuinely absent still fails, so the cases above cannot
  // be passing because CJK matches everything.
  check('an absent Chinese name still fails',
    checkCompanyMatch('我们是阿里巴巴的招聘团队', '腾讯'), false);
  // 京東 above is Han despite its Japanese surroundings. Exercise Hiragana
  // and Katakana separately.
  check('a short Hiragana name matches inside running text',
    checkCompanyMatch('あおの採用チームです', 'あお'), true);
  check('a short Katakana name matches inside running text',
    checkCompanyMatch('テクの採用チームです', 'テク'), true);
  // Korean separates words but attaches particles directly to names.
  check('a Korean name matches when spaced as a word',
    checkCompanyMatch('네이버랩스 채용팀입니다', '네이버랩스'), true);
  check('a Korean name matches with an attached possessive particle',
    checkCompanyMatch('네이버랩스의 채용팀입니다', '네이버랩스'), true);
  check('a short Korean name matches with an attached subject particle',
    checkCompanyMatch('카카오가 알려드립니다', '카카오'), true);
  check('a Korean name matches with an attached multi-character particle',
    checkCompanyMatch('네이버랩스에서 연락드립니다', '네이버랩스'), true);
  check('...and is refused inside a longer Hangul word',
    checkCompanyMatch('앞네이버랩스뒤 채용팀입니다', '네이버랩스'), false);
  check('a particle cannot match inside a longer suffix',
    checkCompanyMatch('네이버랩스의자 채용팀입니다', '네이버랩스'), false);
  check('an attached particle does not remove the left boundary',
    checkCompanyMatch('앞네이버랩스의 채용팀입니다', '네이버랩스'), false);
  check('a Korean name matches with a formal copular ending',
    checkCompanyMatch('안녕하세요, 네이버랩스입니다.', '네이버랩스'), true);
  check('a consonant-ending Korean name matches with a polite copular ending',
    checkCompanyMatch('안녕하세요, 네이버랩스이에요.', '네이버랩스'), true);
  check('a vowel-ending Korean name matches with a contracted polite copular ending',
    checkCompanyMatch('안녕하세요, 카카오예요.', '카카오'), true);
  check('a copular ending does not remove the right boundary',
    checkCompanyMatch('네이버랩스입니다팀', '네이버랩스'), false);
  check('a copular ending does not remove the left boundary',
    checkCompanyMatch('앞네이버랩스입니다.', '네이버랩스'), false);
  for (const [label, body] of [
    ['particle', '네이버랩스의 채용팀입니다'],
    ['copular ending', '네이버랩스입니다'],
  ]) {
    const koreanReply = matchCandidates([{
      from: 'recruiting@other.example',
      subject: 'Interview invitation',
      body_snippet: body,
    }], [{ num: 6, company: '네이버랩스', role: 'Backend Engineer' }], [])[0];
    check(`a Korean company mention with a ${label} identifies the tracked application`,
      koreanReply?.application_num, 6);
    check(`the matched Korean reply with a ${label} has high confidence`, koreanReply?.confidence, 'high');
  }

  for (const { script, company, standalone, inflected, prefixed, extended } of [
    { script: 'Devanagari', company: 'टाटा', standalone: 'टाटा कंपनी',
      inflected: 'टाटामध्ये अर्ज', prefixed: 'महाटाटामध्ये अर्ज', extended: 'टाटामध्येकल्पना अर्ज' },
    { script: 'Bengali', company: 'টাটা', standalone: 'টাটা কোম্পানি',
      inflected: 'টাটাতে আবেদন', prefixed: 'নবটাটাতে আবেদন', extended: 'টাটাতেওয়ালা আবেদন' },
  ]) {
    check(`a standalone ${script} company name matches`, checkCompanyMatch(standalone, company), true);
    check(`an attached ${script} suffix matches`, checkCompanyMatch(inflected, company), true);
    check(`an attached ${script} suffix retains the left boundary`, checkCompanyMatch(prefixed, company), false);
    check(`an attached ${script} suffix retains the right boundary`, checkCompanyMatch(extended, company), false);
  }
  check('a Bengali company matches with a dependent-vowel genitive ending',
    checkCompanyMatch('গুগলের নিয়োগ দল', 'গুগল'), true);
  check('a Bengali company matches with a dependent-vowel locative ending',
    checkCompanyMatch('গুগলে আবেদন করুন', 'গুগল'), true);
  check('a dependent Bengali ending retains the left boundary',
    checkCompanyMatch('নবগুগলের নিয়োগ দল', 'গুগল'), false);
  check('a dependent Bengali ending retains the right boundary',
    checkCompanyMatch('গুগলেরও আবেদন করুন', 'গুগল'), false);

  // ── 2c. Length is counted in CODE POINTS, not UTF-16 units ──
  // `String.length` counts units, so a three-character name built from
  // supplementary-plane characters reports 4 and slipped past SHORT_NAME_MAX
  // into the substring path — the same name would be boundary-checked in the
  // BMP (CodeRabbit, #3001).
  check('a 3-code-point astral name is treated as short, not substring-matched',
    checkCompanyMatch('prefix𐐀BCsuffix', '𐐀BC'), false);
  check('...and still matches when it stands as a word',
    checkCompanyMatch('bienvenue chez 𐐀BC', '𐐀BC'), true);

  // ── 3. End to end: the reply must not land on the placeholder row ──
  // Both applications exist; the mail belongs to neither. Before the fix it was
  // attributed to #1 with confidence `high` on the strength of a "?".
  const apps = [
    { num: 1, company: '?', role: 'Developpeur Fullstack' },
    { num: 2, company: 'Acme', role: 'Backend Engineer' },
  ];
  const candidates = [{
    message_id: 'm1',
    from: 'rh@societe-sans-rapport.com',
    subject: 'Suite a votre candidature',
    body_snippet: 'Seriez-vous disponible pour un interview la semaine prochaine ?',
  }];
  const matched = matchCandidates(candidates, apps, []);
  const onPlaceholder = matched.filter((m) => m.application_num === 1);
  if (onPlaceholder.length === 0) {
    pass('an unrelated reply no longer attaches to the "?" application');
  } else {
    fail(`still attached to the placeholder row: ${JSON.stringify(onPlaceholder)}`);
  }

  // Guard: a reply that genuinely names a tracked company still matches, so the
  // fix cannot be passing case 3 by matching nothing at all.
  const realMatch = matchCandidates([{
    message_id: 'm2',
    from: 'talent@acme.com',
    subject: 'Acme — Backend Engineer',
    body_snippet: 'Nous aimerions vous proposer un interview.',
  }], apps, []);
  const onAcme = realMatch.filter((m) => m.application_num === 2);
  if (onAcme.length === 1 && onAcme[0].confidence === 'high') {
    pass('a reply naming the company and role still matches it with high confidence');
  } else {
    fail(`real match regressed: ${JSON.stringify(realMatch)}`);
  }
  const similarApps = [
    { num: 3, company: 'Snap', role: 'Backend Engineer', status: 'Applied', date: '2026-11-01' },
    { num: 4, company: 'Meta', role: 'Data Analyst', status: 'Applied', date: '2026-11-01' },
    { num: 5, company: 'Meta', role: 'Product Designer', status: 'Applied', date: '2026-11-01' },
  ];
  check('interview wording does not turn a substring into a high-confidence match',
    matchCandidates([{
      from: 'recruiting@other.example',
      subject: 'Next steps',
      body_snippet: 'We would like to schedule an interview. Our product takes a snapshot of sales.',
      received_at: '2026-12-10',
    }], similarApps)[0]?.signals.join(','), 'no-match');
  check('rejection wording does not turn a substring into a company-wide rejection',
    matchCandidates([{
      from: 'talent@other.example',
      subject: 'Your application',
      body_snippet: 'Thank you for your interest in our Metadata Platform team. Unfortunately, we have decided to move forward with other candidates.',
      received_at: '2026-12-10',
    }], similarApps)[0]?.signals.join(','), 'no-match');
} catch (error) {
  fail(`reply-matcher tests could not run: ${error.message}`);
}
