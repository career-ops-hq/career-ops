// tests/liveness-redirect-landing.test.mjs — a dead posting URL that redirects to
// a generic careers landing page is expired when the page never names the role,
// and stays uncertain when it does (a migrated posting keeps its title).
import { pass, fail } from './helpers.mjs';
import { classifyLiveness } from '../liveness-core.mjs';

console.log('\nliveness-core — redirect to a generic landing page');

const landing = 'Search jobs at Example Bank. Browse open roles by team. Teller. Branch Manager. Loan Officer. Apply now. '.repeat(4);
const base = {
  status: 200,
  requestedUrl: 'https://careers.examplebank.test/sr-analyst-fraud/job/28389898',
  finalUrl: 'https://www.examplebank.test/careers/',
  bodyText: landing,
  applyControls: ['Apply now'],
};

const dead = classifyLiveness({ ...base, expectedTitle: 'Sr. Analyst, Fraud Risk Management' });
dead.result === 'expired' && dead.code === 'redirected_to_landing'
  ? pass('landing page that omits the role title -> expired')
  : fail(`landing page without title classified ${dead.result} (${dead.code})`);

const noTitle = classifyLiveness(base);
noTitle.result === 'uncertain' && noTitle.code === 'redirected_off_posting'
  ? pass('no title supplied -> still uncertain (unchanged)')
  : fail(`no-title redirect classified ${noTitle.result} (${noTitle.code})`);

const migrated = classifyLiveness({
  ...base,
  finalUrl: 'https://www.examplebank.test/careers/search?q=fraud',
  bodyText: `${landing} Sr. Analyst, Fraud Risk Management. `.repeat(2),
  expectedTitle: 'Sr. Analyst, Fraud Risk Management',
});
migrated.result === 'uncertain' && migrated.code === 'redirected_off_posting'
  ? pass('landing page that names the role -> uncertain, not expired')
  : fail(`titled landing classified ${migrated.result} (${migrated.code})`);

const keptId = classifyLiveness({
  ...base,
  finalUrl: 'https://jobs.examplebank.test/sr-analyst-fraud/job/28389898',
  bodyText: 'Sr. Analyst, Fraud Risk Management. Own fraud reviews and reporting for the bank. '.repeat(6),
  expectedTitle: 'Sr. Analyst, Fraud Risk Management',
});
keptId.result === 'active'
  ? pass('redirect that keeps the job id stays active')
  : fail(`same-id redirect classified ${keptId.result} (${keptId.code})`);

const shouted = classifyLiveness({
  ...base,
  finalUrl: 'https://www.examplebank.test/careers/search?q=fraud',
  bodyText: `${landing} SR. ANALYST, FRAUD RISK MANAGEMENT. `.repeat(2),
  expectedTitle: 'Sr. Analyst, Fraud Risk Management',
});
shouted.result === 'uncertain' && shouted.code === 'redirected_off_posting'
  ? pass('the role title matches regardless of letter case')
  : fail(`upper-case title classified ${shouted.result} (${shouted.code})`);

const unrendered = classifyLiveness({ ...base, bodyText: '', applyControls: [], expectedTitle: 'Sr. Analyst, Fraud Risk Management' });
unrendered.result === 'uncertain' && unrendered.code !== 'redirected_to_landing'
  ? pass('an unrendered page behind a redirect stays uncertain')
  : fail(`unrendered redirect classified ${unrendered.result} (${unrendered.code})`);

const taggedTitle = 'Software Engineer - Remote United States of America';
const migratedTagged = classifyLiveness({
  ...base,
  finalUrl: 'https://www.examplebank.test/careers/search?q=engineer',
  bodyText: `${landing} Software Engineer. Build and run services. `.repeat(2),
  expectedTitle: taggedTitle,
});
migratedTagged.result === 'uncertain' && migratedTagged.code === 'redirected_off_posting'
  ? pass('a location tag in the stored title does not expire a page that names the role')
  : fail(`tagged title classified ${migratedTagged.result} (${migratedTagged.code})`);

const bracketTagged = classifyLiveness({
  ...base,
  finalUrl: 'https://www.examplebank.test/careers/search?q=engineer',
  bodyText: `${landing} Software Engineer. Build and run services. `.repeat(2),
  expectedTitle: 'Software Engineer (Remote - United States of America)',
});
bracketTagged.result === 'uncertain'
  ? pass('a parenthetical location tag in the stored title does not expire a page that names the role')
  : fail(`parenthetical tag classified ${bracketTagged.result} (${bracketTagged.code})`);

const deadTagged = classifyLiveness({ ...base, expectedTitle: taggedTitle });
deadTagged.result === 'expired' && deadTagged.code === 'redirected_to_landing'
  ? pass('a tagged title still expires a landing page that never names the role')
  : fail(`tagged title on a landing page classified ${deadTagged.result} (${deadTagged.code})`);

const signIn = (extra) => classifyLiveness({
  ...base,
  expectedTitle: 'Sr. Analyst, Fraud Risk Management',
  ...extra,
});
const signInBody = signIn({
  finalUrl: 'https://careers.examplebank.test/account',
  bodyText: 'Please sign in to continue to your account. Use your email address and password. '.repeat(6),
  applyControls: [],
});
signInBody.result === 'uncertain' && signInBody.code === 'sign_in_required'
  ? pass('a sign-in page behind a redirect (body text) -> uncertain')
  : fail(`sign-in body classified ${signInBody.result} (${signInBody.code})`);

const signInUrl = signIn({
  finalUrl: 'https://careers.examplebank.test/login?next=%2Fjob',
  bodyText: 'Email address. Password. Forgot your password? Remember this device. '.repeat(8),
  applyControls: [],
});
signInUrl.result === 'uncertain' && signInUrl.code === 'sign_in_required'
  ? pass('a sign-in page behind a redirect (URL) -> uncertain')
  : fail(`sign-in URL classified ${signInUrl.result} (${signInUrl.code})`);

const navSignIn = signIn({ bodyText: `${landing} Sign in. Register. `.repeat(2) });
navSignIn.result === 'expired' && navSignIn.code === 'redirected_to_landing'
  ? pass('a landing page with a Sign in nav link is still expired')
  : fail(`landing page with a sign-in link classified ${navSignIn.result} (${navSignIn.code})`);

const dept = classifyLiveness({
  ...base,
  bodyText: `${landing} Director of Sales. Lead the sales team. `.repeat(2),
  expectedTitle: 'Director - Engineering',
});
dept.result === 'expired' && dept.code === 'redirected_to_landing'
  ? pass('a department suffix stays in the match: "Director of Sales" is not "Director - Engineering"')
  : fail(`department suffix classified ${dept.result} (${dept.code})`);

const consent = signIn({ bodyText: `${landing} You need to sign a consent form before applying. `.repeat(2) });
consent.code === 'redirected_to_landing'
  ? pass('"You need to sign a consent form" is not a sign-in prompt')
  : fail(`consent wording classified ${consent.result} (${consent.code})`);

// A board's apply link hands the reader to the employer's own page (LaraJobs,
// #8320). The id in the link is the board's, so its absence from the employer's
// address does not say the posting closed. It does not make that page the
// posting either: the redirect stays unconfirmed, as it was before, and only
// the expired verdict is gone.
const employerForm = 'Join Acme. Tell us about yourself. First name. Last name. Email. Upload your resume. Submit application. '.repeat(4);
const digitRunAd = 'https://board.example.test/jobs/acme-php-developer-01m9012345dk6hyjydk6zfmzq1/apply';
const handoff = (extra) => classifyLiveness({
  status: 200,
  requestedUrl: digitRunAd,
  finalUrl: 'https://careers.acme.test/openings/php',
  bodyText: employerForm,
  applyControls: ['Submit application'],
  expectedTitle: 'PHP Developer',
  ...extra,
});
const offPosting = (verdict) => verdict.result === 'uncertain' && verdict.code === 'redirected_off_posting';

const titleUnnamed = handoff();
offPosting(titleUnnamed)
  ? pass('an apply link that lands on the employer\'s page, title unnamed -> uncertain, not expired')
  : fail(`application handoff classified ${titleUnnamed.result} (${titleUnnamed.code})`);

const anotherRole = handoff({ bodyText: `${employerForm} Senior Accountant. Apply now.`, applyControls: ['Apply now'] });
offPosting(anotherRole)
  ? pass('an Apply control on a page for another role does not make the handoff active')
  : fail(`handoff to another role's page classified ${anotherRole.result} (${anotherRole.code})`);

const namedNoControl = handoff({ bodyText: `PHP Developer. ${employerForm}`, applyControls: [] });
offPosting(namedNoControl)
  ? pass('a handoff page that names the role but shows no apply control stays uncertain, not no_apply_control')
  : fail(`handoff naming the role with no control classified ${namedNoControl.result} (${namedNoControl.code})`);

const handoffClosed = handoff({ bodyText: `${employerForm} This position has been filled.` });
handoffClosed.result === 'expired' && handoffClosed.code === 'expired_body'
  ? pass('a closure stated on the employer\'s page still expires the posting')
  : fail(`closed handoff classified ${handoffClosed.result} (${handoffClosed.code})`);

const handoffGone = handoff({ status: 404, bodyText: 'Not found', applyControls: [] });
handoffGone.result === 'expired' && handoffGone.code === 'http_gone'
  ? pass('a 404 at the employer\'s address is a gone posting')
  : fail(`handoff to a 404 classified ${handoffGone.result} (${handoffGone.code})`);

// Most ids hold no run of five digits (0 of 4 on the board on 2026-12-24), so
// the verifier sees a link with no id and reads the landing page as it reads
// any such link's. A sign-in path is the one landing a handoff never reads as
// the posting, whichever id the link carries and whatever the page says.
const plainAd = 'https://board.example.test/jobs/acme-php-developer-01m90yrgy8dk6hyjydk6zfmzq1/apply';
for (const [label, requestedUrl] of [['a digit run in its id', digitRunAd], ['no digit run in its id', plainAd]]) {
  const loginWall = handoff({
    requestedUrl,
    finalUrl: 'https://accounts.acme.test/login?next=%2Fopenings%2Fphp',
    bodyText: `${'Email address. Password. Forgot your password? Remember this device. '.repeat(8)} This position has been filled.`,
    applyControls: ['Apply with LinkedIn'],
  });
  loginWall.result === 'uncertain' && loginWall.code === 'sign_in_required'
    ? pass(`an apply link with ${label} that lands on a sign-in path -> uncertain, whatever the page says`)
    : fail(`handoff to a sign-in path (${label}) classified ${loginWall.result} (${loginWall.code})`);

  const hashRoute = handoff({ requestedUrl, finalUrl: 'https://careers.acme.test/portal#/login' });
  hashRoute.result === 'uncertain' && hashRoute.code === 'sign_in_required'
    ? pass(`an apply link with ${label} that lands on a sign-in hash route -> uncertain`)
    : fail(`handoff to a sign-in hash route (${label}) classified ${hashRoute.result} (${hashRoute.code})`);

  // A return address in the query is not a sign-in page: the page is read as
  // the employer's, and a closure it states still counts.
  const returnAddress = 'https://careers.acme.test/openings/php?next=/login';
  const queryOnly = handoff({ requestedUrl, finalUrl: returnAddress });
  const expectedCode = requestedUrl === digitRunAd ? 'redirected_off_posting' : 'apply_control_visible';
  queryOnly.code === expectedCode
    ? pass(`an apply link with ${label}: a sign-in return address in the query is not a sign-in wall (${expectedCode})`)
    : fail(`handoff with a sign-in return address (${label}) classified ${queryOnly.result} (${queryOnly.code})`);

  const queryOnlyClosed = handoff({ requestedUrl, finalUrl: returnAddress, bodyText: `${employerForm} This position has been filled.` });
  queryOnlyClosed.result === 'expired' && queryOnlyClosed.code === 'expired_body'
    ? pass(`an apply link with ${label}: a return address in the query does not hide a stated closure`)
    : fail(`closed handoff with a sign-in return address (${label}) classified ${queryOnlyClosed.result} (${queryOnlyClosed.code})`);
}

const signInWording = handoff({ requestedUrl: plainAd, bodyText: `${employerForm} Sign in to apply faster next time.` });
signInWording.result === 'active' && signInWording.code === 'apply_control_visible'
  ? pass('sign-in wording on the employer\'s page does not make a link with no id a sign-in wall')
  : fail(`handoff with sign-in wording classified ${signInWording.result} (${signInWording.code})`);

const backOnBoard = handoff({ finalUrl: 'https://board.example.test/', bodyText: landing });
backOnBoard.result === 'expired' && backOnBoard.code === 'redirected_to_landing'
  ? pass('an apply link that lands back on the board is not a handoff')
  : fail(`apply link back on the board classified ${backOnBoard.result} (${backOnBoard.code})`);

const onBoardWww = handoff({ finalUrl: 'https://www.board.example.test/jobs', bodyText: landing });
onBoardWww.result === 'expired' && onBoardWww.code === 'redirected_to_landing'
  ? pass('an apply link that lands on the board\'s www host is not a handoff')
  : fail(`apply link on the board's www host classified ${onBoardWww.result} (${onBoardWww.code})`);

const notApplyLink = handoff({ requestedUrl: 'https://board.example.test/jobs/acme-php-developer-01m9012345dk6hyjydk6zfmzq1', bodyText: landing });
notApplyLink.result === 'expired' && notApplyLink.code === 'redirected_to_landing'
  ? pass('a posting page that leaves its site is not a handoff')
  : fail(`off-site posting redirect classified ${notApplyLink.result} (${notApplyLink.code})`);
