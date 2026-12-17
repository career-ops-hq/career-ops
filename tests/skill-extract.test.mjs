// tests/skill-extract.test.mjs — the shared skill vocabulary + canonical
// extractor (#1896). These fixtures moved here verbatim from upskill.mjs's
// self-test when the tokenizer was relocated (PR 1, pure relocation) — behavior
// must stay byte-identical, so the same assertions now guard the shared module.
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nskill-extract.mjs (shared skill tokenizer, #1896)');

try {
  const { extractSkills, canonicalize } = await import(pathToFileURL(join(ROOT, 'skill-extract.mjs')).href);

  // canonicalization: aliases + display casing, unknown tokens pass through
  const s1 = extractSkills('Needs k8s, golang and Postgres experience; NodeJS a plus');
  for (const expected of ['Kubernetes', 'Go', 'PostgreSQL', 'Node.js']) {
    if (!s1.has(expected)) fail(`extractSkills missing canonical ${expected} (got ${[...s1].join(',')})`);
  }
  if ([...s1].every(x => x !== 'k8s' && x !== 'Postgres')) pass('extractSkills canonicalizes k8s→Kubernetes, golang→Go, Postgres→PostgreSQL, NodeJS→Node.js');
  else fail(`extractSkills left a raw alias in the set: ${[...s1].join(',')}`);

  // symbol-terminated skills: \b-style boundaries would drop all four
  const s1b = extractSkills('Requires C++ and C# on .NET, plus SQL.');
  if (['C++', 'C#', '.NET', 'SQL'].every(x => s1b.has(x))) pass('extractSkills matches symbol-edge skills C++/C#/.NET/SQL');
  else fail(`extractSkills symbol skills => ${[...s1b].join(',')}`);

  // standalone "Go" is case-SENSITIVE: a capitalized token counts; prose does not
  const s1d = extractSkills('Skills: Go, Rust, TypeScript');
  const s1e = extractSkills('willing to go the extra mile; ready to GO live');
  const s1f = extractSkills('Own the Go-to-market strategy and Go-live support');
  const s1g = extractSkills('Backend in Go/Rust (Go preferred). We ship Go.');
  if (s1d.has('Go') && !s1e.has('Go') && !s1f.has('Go') && s1g.has('Go')) {
    pass('extractSkills Go pass: capitalized/punctuation-adjacent count; prose "go"/"GO" and Go-to-market/Go-live do not');
  } else {
    fail(`extractSkills Go handling => list=${s1d.has('Go')} prose=${s1e.has('Go')} hyphen=${s1f.has('Go')} punct=${s1g.has('Go')}`);
  }

  // A sentence or list item that opens with the verb capitalizes it too ("Go
  // above and beyond", "Go to market"), and so does a line that starts a new
  // block. Followed by any other word, or inside a sentence, the capitalized
  // name is still the language, and a line that goes on after "or" or "and",
  // or a word after "e.g." or "i.e." in any letter case, is inside one. A list
  // item after "and", or a sentence after "U.S.", still opens with the verb.
  const goNamed = ['Go or Rust in production', '- Go, Python and SQL', 'Go is a plus.', '- Go tooling and modules',
    'Python or Go to build backend services', 'Go above and beyond. Go or Rust in production',
    'Python or\nGo to build backend services', 'Python or\r\nGo to build backend services', 'Kotlin and\nGo to build services',
    'Kotlin and \nGo to build services', 'Use e.g. Go to build backend services', 'A compiled language, i.e. Go to build CLIs',
    'Pick a compiled language. E.g. Go to build backend services', 'A compiled language, I.E. Go to build CLIs'];
  const goVerbs = ['Go above and beyond for our customers', '- Go beyond the brief when it matters', '* Go the extra mile for a colleague',
    'Be a champion for our customers. Go above and beyond.', '- Go to market strategy for new regions', '- Go live with the new system',
    'Go To Market Lead', '## What we value\n- Go above and beyond for our customers',
    'Responsibilities\nGo above and beyond for our customers', 'Sales Director\nGo above and beyond for our customers',
    '- Mentor colleagues; and\n  - Go above and beyond', 'We hire across the U.S. Go above and beyond for our customers.'];
  const goMissed = goNamed.filter(text => !extractSkills(text).has('Go'));
  const goLeaks = goVerbs.filter(text => extractSkills(text).has('Go'));
  if (goMissed.length === 0 && goLeaks.length === 0) {
    pass('extractSkills Go pass: a sentence, list item or line that opens "Go above", "Go beyond", "Go the", "Go to" or "Go live" is the verb, also after "U.S." and as a list item after "and"; the language still counts after it, inside a sentence, on a line that goes on after "or"/"and", and after "e.g." or "i.e." in any letter case');
  } else {
    fail(`Go verb openers => missed=${goMissed.join(' | ')} leaked=${goLeaks.join(' | ')}`);
  }

  // lowercase mentions of mixed-case skills resolve to canonical casing
  const s1c = extractSkills('familiar with graphql, pytorch and postgresql');
  if (['GraphQL', 'PyTorch', 'PostgreSQL'].every(x => s1c.has(x))) pass('extractSkills lowercase mentions resolve to canonical casing');
  else fail(`extractSkills lowercase canonical => ${[...s1c].join(',')}`);

  // over-suppression boundary: cv "Java" must NOT match "JavaScript"
  const cv = extractSkills('Expert in Java and AWS.');
  if (!cv.has('JavaScript') && cv.has('Java') && cv.has('AWS')) pass('extractSkills does not let "Java" swallow "JavaScript"');
  else fail(`extractSkills Java/JavaScript boundary => ${[...cv].join(',')}`);

  // canonicalize direct: alias, display casing, unknown pass-through
  if (canonicalize('k8s') === 'Kubernetes' && canonicalize('graphql') === 'GraphQL' && canonicalize('SomeNicheFramework') === 'SomeNicheFramework') {
    pass('canonicalize maps aliases + display casing and passes unknown tokens through unchanged');
  } else {
    fail(`canonicalize => k8s=${canonicalize('k8s')} graphql=${canonicalize('graphql')} unknown=${canonicalize('SomeNicheFramework')}`);
  }

  // Certifications: recognized, but 'SAFe' must never be reachable from the
  // everyday word "safe" — through extractSkills OR through the exported
  // canonicalize(). SAFe is deliberately absent from SKILL_TOKENS and from
  // CANONICAL, and is matched only by the case-sensitive SAFE_CERT_PATTERN.
  // Table-driven over EVERY certification token, asserting both halves: the
  // token is recognized from lowercase prose, AND it canonicalizes to its
  // display form. The second half is the one that matters — a token added to
  // SKILL_TOKENS without a matching CANONICAL entry falls through to DISPLAY,
  // which title-cases it ("pmp" -> "Pmp"), missing the known-skills set. That
  // is the #1851 drift class this module exists to prevent, and it is silent.
  const certificationCases = [
    ['pmp', 'PMP'],
    ['pmi-acp', 'PMI-ACP'],
    ['pgmp', 'PgMP'],
    ['capm', 'CAPM'],
    ['pmbok', 'PMBOK'],
    ['prince2', 'PRINCE2'],
    ['certified scrummaster', 'Certified ScrumMaster'],
    ['cspo', 'CSPO'],
    ['itil', 'ITIL'],
    ['cobit', 'COBIT'],
    ['togaf', 'TOGAF'],
    ['lean six sigma', 'Lean Six Sigma'],
    ['six sigma', 'Six Sigma'],
    ['cissp', 'CISSP'],
    ['cism', 'CISM'],
    ['cipp', 'CIPP'],
    // Alternate spellings of credentials already above, each expected to land
    // on the SAME display string. This is the pairing that stops the tool
    // telling someone to earn a certification their CV already lists: the
    // known-skills set is built from the CV's spelling and the gap map from the
    // JD's, so the two only cancel if both collapse to one form. Written next to
    // their fused siblings on purpose — a future edit that changes one display
    // string and not the other fails here rather than in a user's gap map.
    ['certified scrum master', 'Certified ScrumMaster'],
    ['certified scrum product owner', 'CSPO'],
    ['pmi acp', 'PMI-ACP'],
    ['prince 2', 'PRINCE2'],
    ['lean six-sigma', 'Lean Six Sigma'],
    ['six-sigma', 'Six Sigma'],
  ];
  const certFailures = [];
  for (const [raw, display] of certificationCases) {
    const found = extractSkills(`Requires ${raw} certification.`);
    if (!found.has(display)) certFailures.push(`extract "${raw}" => ${[...found].join(',') || '(none)'}`);
    if (canonicalize(raw) !== display) certFailures.push(`canonicalize("${raw}") => ${canonicalize(raw)}`);
  }
  if (certFailures.length === 0) {
    pass(`extractSkills + canonicalize cover all ${certificationCases.length} certification tokens`);
  } else {
    fail(`certification coverage => ${certFailures.join(' | ')}`);
  }

  // 'Lean Six Sigma' must win over 'Six Sigma' — longest-first alternation,
  // same convention as 'React Native' before 'React'.
  const lss = extractSkills('Lean Six Sigma Black Belt preferred.');
  if (lss.has('Lean Six Sigma') && !lss.has('Six Sigma')) pass('extractSkills prefers "Lean Six Sigma" over the shorter "Six Sigma"');
  else fail(`extractSkills Lean Six Sigma precedence => ${[...lss].join(',')}`);

  // SAFe is handled separately (case-sensitive pattern, absent from SKILL_TOKENS
  // and CANONICAL), so it is asserted here rather than in the table above.
  const certs = extractSkills('PMP and PMI-ACP required; ITIL and CISSP preferred; SAFe a plus.');
  if (certs.has('PMP') && certs.has('PMI-ACP') && certs.has('ITIL') && certs.has('CISSP') && certs.has('SAFe')) {
    pass('extractSkills recognizes certifications alongside the case-sensitive SAFe match');
  } else {
    fail(`extractSkills certifications => ${[...certs].join(',')}`);
  }

  const prose = extractSkills('Maintain a safe working environment; safety is our priority.');
  if (!prose.has('SAFe')) pass('extractSkills does not read the word "safe" in prose as the SAFe certification');
  else fail(`extractSkills prose-safe boundary => ${[...prose].join(',')}`);

  // The case above is rejected on CASE alone, so it holds the `(?<!\w)` half of
  // SAFE_CERT_PATTERN and nothing else. 'SAFety' is the one that needs the
  // TRAILING `(?!\w)`: it is capitalized exactly like the certification and
  // differs only by what follows. Verified as a real hole rather than a
  // hypothetical — dropping `(?!\w)` makes extractSkills('SAFety training
  // programs') return SAFe, and without this line the suite stays green while
  // it does. The 'SAFe 6' positive is its pair: the boundary must reject a
  // trailing letter without also rejecting a trailing space and digit, which is
  // how the framework's own versioned name is written.
  const safetyProse = extractSkills('SAFety training programs run quarterly.');
  if (!safetyProse.has('SAFe')) pass('extractSkills does not read "SAFety" as the SAFe certification (trailing word boundary)');
  else fail(`extractSkills SAFety boundary => ${[...safetyProse].join(',')}`);

  const safeVersioned = extractSkills('SAFe 6 rollout experience required.');
  if (safeVersioned.has('SAFe')) pass('extractSkills still matches the versioned "SAFe 6" form');
  else fail(`extractSkills SAFe 6 => ${[...safeVersioned].join(',') || '(none)'}`);

  if (canonicalize('safe') === 'safe' && canonicalize('SAFe') === 'SAFe') {
    pass('canonicalize leaves "safe" unchanged and does not fold it into "SAFe"');
  } else {
    fail(`canonicalize safe-boundary => safe=${canonicalize('safe')} SAFe=${canonicalize('SAFe')}`);
  }

  // 'CSM' is deliberately NOT a token: in job-posting text it far more often
  // means Customer Success Manager than Certified ScrumMaster.
  //
  // Two assertions, because the exclusion has two halves and each one alone
  // leaves a hole the other closes:
  //
  //   - CONTEXTUAL: the collision sentence must not yield the credential.
  //     Asserted against that one value rather than `size === 0`, which would
  //     also assert nothing ELSE in the sentence is a skill — a token added
  //     later that legitimately matches "Manager" or "AE" would then fail this
  //     test for a reason it was never about.
  //   - STANDALONE: 'CSM' must not become a skill under ANY name. Narrowing to
  //     the credential above lost this: admitting 'CSM' as its own token makes
  //     extractSkills('CSM required.') return ['CSM'], and the contextual check
  //     still passes because the value it looks for is absent. Verified by
  //     temporarily adding the token — the contextual assertion stayed green.
  const csm = extractSkills('This role is part Customer Success Manager (CSM), partnered with an AE.');
  if (!csm.has('Certified ScrumMaster')) pass('extractSkills does not treat "CSM" as a certification (Customer Success Manager collision)');
  else fail(`extractSkills CSM collision => ${[...csm].join(',')}`);

  const csmAlone = extractSkills('CSM required.');
  if (!csmAlone.has('CSM') && !csmAlone.has('Certified ScrumMaster')) {
    pass('extractSkills does not admit a standalone "CSM" as a skill under any name');
  } else {
    fail(`extractSkills standalone CSM => ${[...csmAlone].join(',')}`);
  }

  // ── Marketing / GTM vocabulary ────────────────────────────────────────────
  // Same structural blindness the certification block was added for, one
  // discipline over. Every token above the marketing block is an engineering
  // tool or a delivery credential, so a marketing-operations candidate's gap
  // map could only ever report the handful of engineering words that happened
  // to appear in their reports. Measured on a real marketing-operations
  // corpus: "ABM" was named as an explicit gap in several linked reports and
  // was invisible throughout, while the top-ranked gap the tool could see was
  // a COMPANY NAME quoted inside those same ABM sentences.
  //
  // Table-driven, both halves, exactly like the certification table: the token
  // is recognized from lowercase prose AND canonicalizes to its display form.
  // A token added to SKILL_TOKENS without a matching CANONICAL entry falls
  // through to DISPLAY, which title-cases it ("abm" -> "Abm") and misses the
  // known-skills set — silent drift, the class this module exists to prevent.
  const marketingCases = [
    ['ABM', 'ABM'],
    ['account-based marketing', 'ABM'],
    ['account based marketing', 'ABM'],
    ['DSP', 'DSP'],
    ['demand-side platform', 'DSP'],
    ['demand side platform', 'DSP'],
    ['programmatic display', 'Programmatic'],
    ['programmatic advertising', 'Programmatic'],
    ['programmatic media', 'Programmatic'],
    ['media agency management', 'Media Agency Management'],
    ['media agency', 'Media Agency Management'],
    ['demand generation', 'Demand Generation'],
    ['demand gen', 'Demand Generation'],
    ['marketing automation', 'Marketing Automation'],
    ['marketing operations', 'Marketing Operations'],
    ['revenue operations', 'RevOps'],
    ['revops', 'RevOps'],
    ['lifecycle marketing', 'Lifecycle Marketing'],
    ['product marketing', 'Product Marketing'],
    ['partner marketing', 'Partner Marketing'],
    ['performance marketing', 'Performance Marketing'],
    ['growth marketing', 'Growth Marketing'],
    ['field marketing', 'Field Marketing'],
    ['content marketing', 'Content Marketing'],
    ['email marketing', 'Email Marketing'],
    ['paid media', 'Paid Media'],
    ['paid social', 'Paid Social'],
    ['paid search', 'Paid Search'],
    ['conversion rate optimization', 'Conversion Rate Optimization'],
    ['marketing mix modeling', 'Media Mix Modeling'],
    ['media mix modeling', 'Media Mix Modeling'],
    ['seo', 'SEO'],
    ['sem', 'SEM'],
    ['ppc', 'PPC'],
    // Platforms a marketing CV actually lists. These matter most on the KNOWN
    // side: without them the known-skills set built from a marketing cv.md came
    // back with 5 entries, so almost nothing could be excluded as already-held.
    ['hubspot', 'HubSpot'],
    ['marketo', 'Marketo'],
    ['pardot', 'Pardot'],
    ['braze', 'Braze'],
    ['klaviyo', 'Klaviyo'],
    ['onesignal', 'OneSignal'],
    ['intercom', 'Intercom'],
    ['semrush', 'SEMrush'],
    ['ahrefs', 'Ahrefs'],
    ['demandbase', 'Demandbase'],
    ['6sense', '6sense'],
    ['google ads', 'Google Ads'],
    ['google analytics', 'Google Analytics'],
    ['ga4', 'GA4'],
    ['google tag manager', 'Google Tag Manager'],
    ['amplitude', 'Amplitude'],
    ['mixpanel', 'Mixpanel'],
    ['n8n', 'n8n'],
    ['zapier', 'Zapier'],
  ];
  const marketingFailures = [];
  for (const [raw, display] of marketingCases) {
    const found = extractSkills(`Experience with ${raw} required.`);
    if (!found.has(display)) marketingFailures.push(`extract "${raw}" => ${[...found].join(',') || '(none)'}`);
    if (canonicalize(raw) !== display) marketingFailures.push(`canonicalize("${raw}") => ${canonicalize(raw)}`);
  }
  if (marketingFailures.length === 0) {
    pass(`extractSkills + canonicalize cover all ${marketingCases.length} marketing/GTM tokens`);
  } else {
    fail(`marketing vocabulary coverage => ${marketingFailures.join(' | ')}`);
  }

  // Longest-first alternation within the marketing families, same convention as
  // 'React Native' before 'React' and 'Lean Six Sigma' before 'Six Sigma'.
  const mktPrecedence = extractSkills('Own media agency management and account-based marketing.');
  if (mktPrecedence.has('Media Agency Management') && mktPrecedence.has('ABM')) {
    pass('extractSkills prefers the longest marketing form ("Media Agency Management", "Account-Based Marketing")');
  } else {
    fail(`marketing precedence => ${[...mktPrecedence].join(',')}`);
  }

  // A soft_gap sentence in the shape reports actually write them: the skill
  // named inside quoted JD language and prose, not as a bare list item. This is
  // the string shape the tool was silently dropping.
  const realGap = extractSkills(
    "ABM: 'Building a world-class Account-Based Marketing capability' is a CORE REMIT, " +
    "and 'deep expertise across… ABM' sits in the basic quals"
  );
  if (realGap.has('ABM')) pass('extractSkills finds ABM in a report-shaped soft_gap sentence');
  else fail(`soft_gap sentence => ${[...realGap].join(',') || '(none)'}`);

  // ── Deliberate omissions (the CSM precedent) ──────────────────────────────
  // Each of these is a legitimate marketing abbreviation whose everyday or
  // adjacent meaning collides hard enough that admitting it would mint phantom
  // gaps out of ordinary prose. Same asymmetry argument as 'CSM': a missing
  // alias costs a real skill once, visibly; a false one costs "go learn X" on
  // every posting that happens to use the word.

  // 'CRO' is Conversion Rate Optimization in marketing prose and Chief Revenue
  // Officer in the org chart, and GTM postings are full of the second one.
  const cro = extractSkills('This role reports to the CRO and partners with Sales.');
  if (!cro.has('CRO') && !cro.has('Conversion Rate Optimization')) {
    pass('extractSkills does not treat "CRO" as a skill (Chief Revenue Officer collision)');
  } else {
    fail(`CRO collision => ${[...cro].join(',')}`);
  }

  // 'GEO' is Generative Engine Optimization in AI-search work and "geography"
  // everywhere else, including the location prose in most postings.
  const geo = extractSkills('Supports customers across the EMEA geo and the APAC geo.');
  if (!geo.has('GEO')) pass('extractSkills does not read a geography "geo" as Generative Engine Optimization');
  else fail(`GEO collision => ${[...geo].join(',')}`);

  // Bare 'programmatic' is an everyday engineering adjective. Only the media
  // senses ('programmatic display/advertising/media/buying') count.
  const progAccess = extractSkills('Provides programmatic access to the billing API.');
  if (!progAccess.has('Programmatic')) {
    pass('extractSkills does not read "programmatic access" as programmatic media buying');
  } else {
    fail(`programmatic-access collision => ${[...progAccess].join(',')}`);
  }

  // 'Segment' (the CDP) is the worst offender in this family: "segment" is an
  // everyday noun in exactly the prose this vocabulary was added to read, and
  // marketing JDs are built out of it.
  const segmentProse = extractSkills('Define the enterprise segment and re-route each segment through the journey.');
  if (!segmentProse.has('Segment')) pass('extractSkills does not read an audience "segment" as the Segment CDP');
  else fail(`Segment collision => ${[...segmentProse].join(',')}`);

  // 'Iterable' (the ESP) collides with the programming term, and this module is
  // shared with jd-skill-gap, which runs over full engineering JDs.
  const iterableProse = extractSkills('The function accepts any iterable and returns a generator.');
  if (!iterableProse.has('Iterable')) pass('extractSkills does not read a programming "iterable" as the Iterable ESP');
  else fail(`Iterable collision => ${[...iterableProse].join(',')}`);

  // ── ABM is NOT Demandbase ─────────────────────────────────────────────────
  // The single most consequential boundary in this block, and the one an
  // "obvious" alias would get wrong. Demandbase is an ABM PLATFORM; owning a
  // seat in it is not owning an ABM program, and a careful evaluation says so
  // explicitly — platform familiarity is the honest adjacent claim, program
  // ownership is not.
  //
  // Aliasing Demandbase -> ABM would put ABM in the known-skills set built from
  // a CV that lists the tool, suppressing the exact gap this vocabulary was
  // added to surface — re-burying the bug one layer deeper, where it reads as
  // "no gap found" instead of "vocabulary missing". Same rule as the module's
  // no-umbrella-aliases policy: "cloud" must never count as knowing AWS.
  if (canonicalize('demandbase') === 'Demandbase' && canonicalize('abm') === 'ABM') {
    pass('canonicalize keeps Demandbase and ABM distinct (platform familiarity is not program ownership)');
  } else {
    fail(`Demandbase/ABM conflation => demandbase=${canonicalize('demandbase')} abm=${canonicalize('abm')}`);
  }

  const dbOnly = extractSkills('**Paid:** Google Ads, Demandbase');
  if (dbOnly.has('Demandbase') && !dbOnly.has('ABM')) {
    pass('a CV line listing Demandbase does not put ABM in the known-skills set');
  } else {
    fail(`Demandbase line leaked ABM => ${[...dbOnly].join(',')}`);
  }

  // 'SEM' must not fire inside 'SEMrush', and 'SEO' must survive next to it.
  const semBoundary = extractSkills('Search: SEMrush, Google Ads/AdWords');
  if (semBoundary.has('SEMrush') && !semBoundary.has('SEM')) {
    pass('extractSkills matches SEMrush without also firing the shorter SEM token');
  } else {
    fail(`SEM/SEMrush boundary => ${[...semBoundary].join(',')}`);
  }
  // Testing / QA + observability (2026-09-20). Same two halves as the
  // certification table: the token is recognized from ordinary JD prose, AND it
  // canonicalizes to its display form, so a CV that names it suppresses the gap.
  const qaCases = [
    ['junit', 'JUnit'], ['testng', 'TestNG'], ['nunit', 'NUnit'],
    ['xunit', 'xUnit'], ['mstest', 'MSTest'], ['cucumber', 'Cucumber'],
    ['mockito', 'Mockito'], ['jest', 'Jest'], ['pytest', 'pytest'],
    ['selenium', 'Selenium'], ['playwright', 'Playwright'],
    ['cypress', 'Cypress'], ['karate', 'Karate'], ['postman', 'Postman'],
    ['tdd', 'TDD'], ['bdd', 'BDD'],
    ['opentelemetry', 'OpenTelemetry'], ['otel', 'OpenTelemetry'],
    ['elk', 'ELK'], ['splunk', 'Splunk'], ['cloudwatch', 'CloudWatch'],
  ];
  const qaFailures = [];
  for (const [raw, display] of qaCases) {
    const found = extractSkills(`Requires ${raw} experience.`);
    if (!found.has(display)) qaFailures.push(`extract "${raw}" => ${[...found].join(',') || '(none)'}`);
    if (canonicalize(raw) !== display) qaFailures.push(`canonicalize("${raw}") => ${canonicalize(raw)}`);
  }
  if (qaFailures.length === 0) pass(`extractSkills covers all ${qaCases.length} testing/observability tokens (recognition + canonical form)`);
  else fail(`testing/observability coverage => ${qaFailures.join(' | ')}`);

  // The real report shape this was added for: report 463's Essential
  // Requirements row, where JUnit/Cucumber previously extracted as nothing.
  const jd = extractSkills('Core Java, Spring Boot, JUnit, Cucumber; TDD/BDD discipline | Observability: Grafana, ELK/Loki, Splunk, CloudWatch');
  const wanted = ['JUnit', 'Cucumber', 'TDD', 'BDD', 'ELK', 'Splunk', 'CloudWatch'];
  if (wanted.every(x => jd.has(x))) pass('extractSkills recovers the JUnit/Cucumber/TDD/BDD + log-stack gaps from a real gap row');
  else fail(`report-463 gap row => ${[...jd].join(',')}`);

  // AI / ML spellings (2026-10-04). Same two halves as the tables above, for
  // the other ways a CV writes an AI/ML skill the vocabulary already has.
  const aiCases = [
    ['huggingface', 'Hugging Face'], ['sklearn', 'scikit-learn'],
    ['large language model', 'LLMs'], ['large language models', 'LLMs'],
    ['retrieval-augmented generation', 'RAG'], ['retrieval augmented generation', 'RAG'],
    ['natural language processing', 'NLP'],
  ];
  const aiFailures = [];
  for (const [raw, display] of aiCases) {
    const found = extractSkills(`Requires ${raw} experience.`);
    if (!found.has(display)) aiFailures.push(`extract "${raw}" => ${[...found].join(',') || '(none)'}`);
    if (canonicalize(raw) !== display) aiFailures.push(`canonicalize("${raw}") => ${canonicalize(raw)}`);
  }
  if (aiFailures.length === 0) pass(`extractSkills covers all ${aiCases.length} AI/ML alternate spellings (recognition + canonical form)`);
  else fail(`AI/ML spelling coverage => ${aiFailures.join(' | ')}`);

  // None of them reaches past the skill it names: not funnel prose that says
  // "fine tuning" or "fine-tune", not a smaller model class, not "natural
  // language" as an everyday phrase.
  const aiNegatives = [
    ['Fine tuning the funnel to lift ROAS', 'Fine-tuning'],
    ['Fine-tune campaign spend across paid channels', 'Fine-tuning'],
    ['Experience with small language models on edge devices', 'LLMs'],
    ['Answer natural language questions over the warehouse', 'NLP'],
  ];
  const aiLeaks = aiNegatives.filter(([text, skill]) => extractSkills(text).has(skill));
  if (aiLeaks.length === 0) pass('the AI/ML spellings stay off "fine tuning"/"fine-tune" prose, small language models and "natural language" prose');
  else fail(`AI/ML spelling over-match => ${aiLeaks.map(([text, skill]) => `${skill} in "${text}"`).join(' | ')}`);

  // End to end, on the Skills line of the shipped example CV
  // (examples/dual-track-engineer-instructor/cv.md), which jd-skill-gap used to
  // answer with Hugging Face as a gap.
  const { classifySkillGaps } = await import(pathToFileURL(join(ROOT, 'jd-skill-gap.mjs')).href);
  const exampleCv = '## Skills\n\nEngineering: TypeScript, Python (daily), SQL. LangChain, LangGraph, Anthropic SDK, HuggingFace Transformers.\n';
  const classified = classifySkillGaps(['Hugging Face', 'LangChain'], exampleCv);
  if (classified.existing.includes('Hugging Face') && classified.gap.length === 0) {
    pass('jd-skill-gap reads "HuggingFace Transformers" on a CV as the Hugging Face skill, not a gap');
  } else {
    fail(`example-CV Hugging Face => ${JSON.stringify(classified)}`);
  }

  // Fine-tuning is matched outside SKILL_TOKENS, and only where it names the ML
  // skill: as an entry of its own in a list or table row, or on a line that also
  // names a model skill. These are the shapes a CV, a posting and a report's Gap
  // table write it in, across all three spellings; the bare name is what
  // jd-skill-gap passes in to ask whether a skill is known at all.
  const fineTuningNamed = [
    'Fine-tuning', 'finetuning', 'fine tuning',
    'AI/ML: PyTorch, Hugging Face, Fine-tuning, RAG',
    'Techniques: Fine-tuning, distillation, quantization',
    '- **Fine-tuning** (LoRA, QLoRA)',
    '| Fine-tuning | Medium | No production runs yet |',
    'Experience fine-tuning LLMs for classification',
    'LLM fine-tuning and evaluation',
    'Experience with model fine-tuning, evaluation and deployment',
    'Fine-tuning of models for intent classification',
    // examples/cv-example.md, the shipped ML CV
    '- Built NLP pipeline for document classification (BERT fine-tuning, 94% accuracy on legal docs)',
  ];
  const ftMissed = fineTuningNamed.filter(text => !extractSkills(text).has('Fine-tuning'));
  for (const raw of ['fine-tuning', 'finetuning', 'fine tuning']) {
    if (canonicalize(raw) !== 'Fine-tuning') ftMissed.push(`canonicalize("${raw}") => ${canonicalize(raw)}`);
  }
  if (ftMissed.length === 0) pass(`extractSkills reads Fine-tuning in all ${fineTuningNamed.length} list and model-context shapes`);
  else fail(`Fine-tuning missed => ${ftMissed.join(' | ')}`);

  // Everywhere else it is tuning something that is not a model. A skill on the
  // same line is context only when it is a model skill (not Google Ads, not
  // PostgreSQL, not Spark, a data tool from the Data / ML / AI block), the word
  // "models" only when it is what is being tuned, and a label in front of a
  // colon is not a list entry (its pair is the "Techniques:" line above).
  const fineTuningProse = [
    'Fine-tuning the funnel to lift ROAS',
    'Owned paid acquisition, fine-tuning bids and budgets across Google Ads and Meta',
    'Fine-tuning PostgreSQL queries and indexes cut p95 latency by 40%',
    'Fine-tuning Spark jobs for cost on Databricks',
    'Fine-tuning dbt models to cut warehouse spend',
    'Fine-tuning attribution models in GA4',
    'Fine-tuning: dbt models to cut warehouse spend',
  ];
  const ftLeaks = fineTuningProse.filter(text => extractSkills(text).has('Fine-tuning'));
  if (ftLeaks.length === 0) pass('extractSkills does not read fine-tuning of funnels, bids, queries, Spark jobs, dbt and attribution models, or a label over prose as the ML skill');
  else fail(`Fine-tuning prose leak => ${ftLeaks.join(' | ')}`);

  // Work tools, Oracle and Machine Learning (2026-12-03). Same two halves as the
  // tables above: recognized in any case, and canonicalized to the display form,
  // so a posting's "JIRA" and a CV's "jira" meet.
  const toolCases = [
    ['jira', 'Jira'], ['JIRA', 'Jira'], ['figma', 'Figma'], ['linux', 'Linux'],
    ['git', 'Git'], ['GIT', 'Git'], ['oracle', 'Oracle'],
    ['machine learning', 'Machine Learning'], ['Machine learning', 'Machine Learning'],
  ];
  const toolFailures = [];
  for (const [raw, display] of toolCases) {
    const found = extractSkills(`Requires ${raw} experience.`);
    if (!found.has(display)) toolFailures.push(`extract "${raw}" => ${[...found].join(',') || '(none)'}`);
    if (canonicalize(raw) !== display) toolFailures.push(`canonicalize("${raw}") => ${canonicalize(raw)}`);
  }
  if (toolFailures.length === 0) pass(`extractSkills covers all ${toolCases.length} work-tool, Oracle and Machine Learning spellings (recognition + canonical form)`);
  else fail(`work-tool coverage => ${toolFailures.join(' | ')}`);

  // 'Git' must not fire inside 'GitHub' or 'GitLab', as 'SEM' must not inside
  // 'SEMrush', and the two CI tokens still match whole.
  const gitHosts = extractSkills('Code on GitHub and GitLab; GitHub Actions and GitLab CI pipelines');
  if (!gitHosts.has('Git') && gitHosts.has('GitHub Actions') && gitHosts.has('GitLab CI')) {
    pass('extractSkills does not read GitHub or GitLab as Git, and still matches GitHub Actions and GitLab CI');
  } else {
    fail(`Git boundary => ${[...gitHosts].join(',')}`);
  }

  // 'Excel' is case-sensitive, like 'Go' and 'SAFe': the spreadsheet counts in a
  // list or a sentence, the verb never does, nor a longer word that starts with
  // it, and canonicalize() leaves "excel" alone so the verb cannot come back
  // through it. A sentence or list item that opens "Excel at" or "Excel in" is
  // the verb as well, also after "U.S." and as a list item after "and"; after a
  // noun, "at" and "in" leave the spreadsheet alone, and so do a line that goes
  // on after "and", a word after "e.g." or "E.G.", and an explicit proficiency
  // level in a bulleted continuation.
  const excelNamed = ['Advanced Excel (pivot tables, VLOOKUP)', 'Microsoft Excel, Word', 'MS-Excel', 'Reporting in Excel.',
    'Skills: Excel, SQL', 'Microsoft Excel at an advanced level', 'Excel integration with Power BI',
    'Excel at stakeholder management. Reporting in Excel.', 'Microsoft Word and\nExcel at an advanced level',
    'Office tools, e.g. Excel at an advanced level', 'Office tools, E.G. Excel at an advanced level',
    'Microsoft Word and\n• Excel at an advanced level',
    'Microsoft Word or\r\n  - Excel at a basic level (pivot tables)',
    'Microsoft Word and\n• Excel at an advanced level\nof proficiency',
    '- Excel at an advanced level of proficiency',
    '- Excel at a basic level\r\n  OF PROFICIENCY',
    '- Excel at an advanced level, especially in creating pivot tables',
    '- Excel at an advanced level, especially in creating\npivot tables',
    '- Excel at an advanced level, especially in creating pivot\r\n  tables',
    '- Excel at an advanced level of proficiency in\ncreating workbooks',
    '- Excel at an advanced level of proficiency with e.g. pivot tables',
    '- Excel at an advanced level of proficiency in I.E. building workbooks',
    '- Excel at intermediate level; Power BI is a plus', '- Excel at expert level.',
    '- Excel at an advanced level\n- Of the reporting tools, Power BI is optional.'];
  const excelProse = ['You will excel in a fast-paced environment', 'Do you excel under pressure?', 'Ambition to excel', 'Excellent written communication',
    'Excel at stakeholder management', 'Our team is growing. Excel in a fast-paced environment', '## Requirements\n- Excel in a fast-paced environment',
    'Worked with clients in the U.S. Excel at stakeholder management.', '- Mentor colleagues; and\n- Excel in a fast-paced environment',
    'Mentor colleagues and\n• Excel at stakeholder management',
    '- Excel at an advanced level of stakeholder management',
    '- Excel at an advanced level\nof stakeholder management',
    '- Excel at an advanced level, especially in stakeholder management',
    '- Excel at an advanced level, especially in coordinating teams\n- Create pivot tables',
    '- Excel at an advanced level, especially in coordinating teams\n2) Create pivot tables',
    '- Excel at an advanced level of proficiency in stakeholder management',
    '- Excel at an advanced level of proficiency with e.g. stakeholder management. Pivot tables are a plus.',
    '- Excel at an advanced level of proficiency\r\n  in stakeholder management',
    '- Excel at an advanced level of proficiency, especially in coordinating teams',
    '- Excel at an advanced level;\r\n  Particularly at coordinating teams',
    '- Excel at an advanced level  \r\n  Of stakeholder management'];
  const excelMissed = excelNamed.filter(text => !extractSkills(text).has('Excel'));
  const excelLeaks = excelProse.filter(text => extractSkills(text).has('Excel'));
  if (excelMissed.length === 0 && excelLeaks.length === 0 && canonicalize('excel') === 'excel' && canonicalize('Excel') === 'Excel') {
    pass('extractSkills Excel pass: the capitalized spreadsheet counts, including proficiency phrases; verb openers and "Excellent" do not');
  } else {
    fail(`Excel handling => missed=${excelMissed.join(' | ')} leaked=${excelLeaks.join(' | ')} canonicalize(excel)=${canonicalize('excel')}`);
  }

  // 'Agile' stays out (see the note above EXCEL_SKILL_PATTERN in
  // skill-extract.mjs). Whatever form it takes later, the adjective and the
  // flexible-working term are not the method.
  const agileProse = ['We are driven to be agile and adaptable', 'Flexible hours with potential for agile working'];
  const agileLeaks = agileProse.filter(text => extractSkills(text).has('Agile'));
  if (agileLeaks.length === 0) pass('extractSkills does not read "agile and adaptable" or "agile working" as the Agile method');
  else fail(`Agile prose leak => ${agileLeaks.join(' | ')}`);

  // End to end in jd-skill-gap: a requirement that opens with one of these names
  // keeps it (the sentence-opener rule only drops words the vocabulary does not
  // know), and "Machine Learning" is one skill, not "Machine" and "Learning".
  const { extractJdSkills } = await import(pathToFileURL(join(ROOT, 'jd-skill-gap.mjs')).href);
  const toolBullets = '## Requirements\n- Jira experience preferred\n- Linux administration\n- Git workflows\n- Oracle databases\n- Excel modelling skills\n- Machine Learning and Python\n';
  const toolSkills = extractJdSkills(toolBullets);
  const toolWanted = ['Jira', 'Linux', 'Git', 'Oracle', 'Excel', 'Machine Learning', 'Python'];
  if (JSON.stringify(toolSkills) === JSON.stringify(toolWanted)) pass('jd-skill-gap keeps a requirement\'s opening tool name and reads "Machine Learning" whole');
  else fail(`jd-skill-gap tool bullets => ${JSON.stringify(toolSkills)}`);

  // A CV that only uses the verb no longer supports the spreadsheet: before the
  // Excel pass, jd-skill-gap's word search found "excel" in this line.
  const verbCv = classifySkillGaps(['Excel'], '## Experience\n- I excel at stakeholder management.\n');
  const listCv = classifySkillGaps(['Excel'], '## Skills\n- Excel, SQL\n');
  if (verbCv.gap.includes('Excel') && listCv.existing.includes('Excel')) {
    pass('jd-skill-gap does not count the verb "excel" on a CV as the Excel skill, and still finds "Excel" in a Skills list');
  } else {
    fail(`jd-skill-gap Excel on a CV => verb ${JSON.stringify(verbCv)} list ${JSON.stringify(listCv)}`);
  }

  // empty / falsy input
  if (extractSkills('').size === 0 && extractSkills(null).size === 0) pass('extractSkills returns an empty set for empty/null input');
  else fail('extractSkills should return {} for empty/null');
} catch (e) {
  fail(`skill-extract tests crashed: ${e.message}`);
}
