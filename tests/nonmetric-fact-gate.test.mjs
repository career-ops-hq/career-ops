import { pass, fail } from './helpers.mjs';
import { assertFacts, delegatedAuthorshipClaims, factClaims, verifyFacts } from '../verify-cv-facts.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

console.log('\nNon-metric fact gate');

const tmp = mkdtempSync(join(tmpdir(), 'career-ops-nonmetric-facts-'));
try {
  const source = join(tmp, 'cv.md');
  const config = join(tmp, 'cv-facts.json');
  writeFileSync(source, 'Senior Platform Engineer at Acme Labs. Built using React and Docker. Cut spend to $120k and closed a €90,000 deal.');
  writeFileSync(config, JSON.stringify({ allow_metrics: [], allow_facts: [], forbidden_phrases: [] }));

  const claims = factClaims('I worked at Acme Labs as a Senior Platform Engineer, using React and Docker.');
  if (claims.some(claim => claim.kind === 'employer' && claim.value === 'acme labs')
      && claims.some(claim => claim.kind === 'title' && claim.value === 'senior platform engineer')
      && claims.some(claim => claim.kind === 'tool' && claim.value === 'react')) {
    pass('extracts employer, title, and tool claims');
  } else {
    fail(`claim extraction incomplete: ${JSON.stringify(claims)}`);
  }

  const supported = verifyFacts('I worked at Acme Labs as a Senior Platform Engineer, using React and Docker.', {
    sourcePaths: [source], configPath: config,
  });
  if (supported.verdict === 'pass' && supported.unsupportedFacts.length === 0) {
    pass('source-backed non-metric facts pass');
  } else {
    fail(`source-backed non-metric facts blocked: ${JSON.stringify(supported)}`);
  }

  const supportedCurrency = verifyFacts('Cut spend to $120k and closed a €90,000 deal.', {
    sourcePaths: [source], configPath: config,
  });
  if (supportedCurrency.verdict === 'pass' && supportedCurrency.invented.length === 0) {
    pass('source-backed currency metrics pass');
  } else {
    fail(`source-backed currency metrics were blocked: ${JSON.stringify(supportedCurrency)}`);
  }

  const unsupportedCurrency = verifyFacts('Generated $5M and saved £2.5M.', {
    sourcePaths: [source], configPath: config,
  });
  if (unsupportedCurrency.verdict === 'block'
      && unsupportedCurrency.invented.includes('$5m')
      && unsupportedCurrency.invented.includes('£2.5m')) {
    pass('unsupported currency metrics block');
  } else {
    fail(`unsupported currency metrics bypassed the fact gate: ${JSON.stringify(unsupportedCurrency)}`);
  }

  const unsupported = verifyFacts('I worked at Invented Labs as a Principal Platform Engineer, using React and Terraform.', {
    sourcePaths: [source], configPath: config,
  });
  if (unsupported.verdict === 'block'
      && unsupported.unsupportedFacts.some(claim => claim.value === 'invented labs')
      && unsupported.unsupportedFacts.some(claim => claim.value === 'principal platform engineer')
      && unsupported.unsupportedFacts.some(claim => claim.value === 'terraform')) {
    pass('unsupported employer, title, and tool claims block');
  } else {
    fail(`unsupported non-metric facts were not blocked: ${JSON.stringify(unsupported)}`);
  }

  const lowercaseUnknownTool = verifyFacts('built using react with kubernetes and google cloud.', {
    sourcePaths: [source], configPath: config,
  });
  if (lowercaseUnknownTool.verdict === 'block'
      && lowercaseUnknownTool.unsupportedFacts.some(claim => claim.value === 'kubernetes')
      && lowercaseUnknownTool.unsupportedFacts.some(claim => claim.value === 'google cloud')) {
    pass('explicit lowercase tool claims fail closed without a whitelist entry');
  } else {
    fail(`lowercase tool claims bypassed the fact gate: ${JSON.stringify(lowercaseUnknownTool)}`);
  }

  const trailingProse = factClaims('I built this using React and Docker for containerized deployments.');
  if (trailingProse.some(claim => claim.kind === 'tool' && claim.value === 'react')
      && trailingProse.some(claim => claim.kind === 'tool' && claim.value === 'docker')
      && !trailingProse.some(claim => claim.value.includes('containerized deployments'))) {
    pass('tool claims stop before trailing prepositional prose');
  } else {
    fail(`tool claim over-captured trailing prose: ${JSON.stringify(trailingProse)}`);
  }

  const connectorTools = factClaims('I built this using React with Redux in Dify.');
  if (connectorTools.some(claim => claim.kind === 'tool' && claim.value === 'react')
      && connectorTools.some(claim => claim.kind === 'tool' && claim.value === 'redux')
      && connectorTools.some(claim => claim.kind === 'tool' && claim.value === 'dify')) {
    pass('tool claims split across with/in connectors');
  } else {
    fail(`connector-separated tool claims were not extracted: ${JSON.stringify(connectorTools)}`);
  }

  // #4394, documented limit. The connector split above is correct for a tool
  // list, but the same `using X in Y` shape carries a place name just as
  // often, and a capitalized proper noun clears isLikelyTool either way. No
  // syntax rule measured so far tells the two apart without failing open on a
  // real tool, so the place is still extracted and a user who means it clears
  // it with an allow_facts entry. Each check below pins both halves: the
  // extraction happens, and allow_facts is what clears it.
  const limitSource = join(tmp, 'cv-place-limit.md');
  writeFileSync(limitSource, 'Built the platform using Django. Shipped the redesign using Figma.');
  const placeAllowConfig = join(tmp, 'cv-facts-place-allow.json');
  writeFileSync(placeAllowConfig, JSON.stringify({
    allow_metrics: [], allow_facts: ['Berlin', 'EMEA'], forbidden_phrases: [],
  }));

  const lifted = 'if extraction stops producing the place name, this limit has been lifted: update this test, do not delete it';
  for (const [label, text, tool, place] of [
    ['a city after "in"', 'Built the platform using Django in Berlin.', 'django', 'berlin'],
    ['a region after "with ... in"', 'Shipped the redesign using Figma with the brand team in EMEA.', 'figma', 'emea'],
  ]) {
    const extracted = factClaims(text);
    if (extracted.some(c => c.kind === 'tool' && c.value === tool)
        && extracted.some(c => c.kind === 'tool' && c.value === place)) {
      pass(`#4394 documented limit: ${label} is still extracted as a tool (${place})`);
    } else {
      // The allow_facts check below assumes the place is extracted, so its
      // failure would only repeat this one under a misleading message.
      fail(`#4394 documented limit changed for ${label}; ${lifted}: ${JSON.stringify(extracted)}`);
      continue;
    }

    const unallowed = verifyFacts(text, { sourcePaths: [limitSource], configPath: config });
    const allowed = verifyFacts(text, { sourcePaths: [limitSource], configPath: placeAllowConfig });
    if (unallowed.verdict === 'block'
        && unallowed.unsupportedFacts.length === 1
        && unallowed.unsupportedFacts[0].value === place
        && allowed.verdict === 'pass'
        && allowed.unsupportedFacts.length === 0) {
      pass(`#4394 documented limit: allow_facts clears ${label} (${place}) and nothing else blocks`);
    } else {
      fail(`#4394 allow_facts did not clear ${label}: ${JSON.stringify({ unallowed, allowed })}`);
    }
  }

  // Skaidon's report on #4004. The comma joins clauses here, and "building"
  // starts the next clause. The split leaves it alone as a whole fragment, and
  // that exact fragment is prose (PROSE_FRAGMENTS). "ai" is a real claim: "not
  // just using AI" does say AI was used, so it stays extracted and the source
  // decides it.
  const commaClause = factClaims('Uses agentic workflows daily, not just using AI, building for it.');
  if (commaClause.some(c => c.kind === 'tool' && c.value === 'ai')
      && !commaClause.some(c => c.value === 'building')) {
    pass('#4394 "building" after a clause comma is prose, not a tool claim');
  } else {
    fail(`clause prose was extracted as a tool: ${JSON.stringify(commaClause)}`);
  }

  // Case does not make the bare word a name. A title-cased "Building" would
  // otherwise pass the tool-shape check and block on a prose fragment.
  for (const word of ['Building', 'BUILDING']) {
    const cased = factClaims(`Uses agentic workflows daily, not just using AI, ${word} for it.`);
    if (cased.some(c => c.kind === 'tool' && c.value === 'ai')
        && !cased.some(c => c.value === 'building')) {
      pass(`#4394 a bare "${word}" after a clause comma is prose, not a tool claim`);
    } else {
      fail(`a bare "${word}" was extracted as a tool: ${JSON.stringify(cased)}`);
    }
  }

  // Only the "building" fragment is dropped. The list does not end there, so a
  // name after it is still a claim the source has to back.
  const buildingMidList = factClaims('Shipped the app using React and Redux, building with Kubernetes.');
  if (['react', 'redux', 'kubernetes'].every(tool => buildingMidList.some(c => c.kind === 'tool' && c.value === tool))
      && !buildingMidList.some(c => c.value === 'building')) {
    pass('#4394 dropping "building" does not end the tool list');
  } else {
    fail(`"building" ended the tool list or was kept: ${JSON.stringify(buildingMidList)}`);
  }

  // Only the bare word is prose. A fragment that starts with "building" can
  // still name a tool, so it stays a claim the source has to back.
  const buildingWithTool = factClaims('Built dashboards using SQL, building Looker models.');
  const buildingName = factClaims('Built the tower using Building Information Modeling.');
  if (buildingWithTool.some(c => c.kind === 'tool' && c.value === 'sql')
      && buildingWithTool.some(c => c.kind === 'tool' && c.value.includes('looker'))
      && buildingName.some(c => c.kind === 'tool' && c.value === 'building information modeling')) {
    pass('#4394 a tool inside a "building" fragment, or named with it, is still a claim');
  } else {
    fail(`a tool inside a "building" fragment was dropped: ${JSON.stringify({ buildingWithTool, buildingName })}`);
  }

  // The fix is the exact word, not its ending. A lowercase product that ends
  // in -ing is still a claim after the first item. The review regression
  // below covers the first item.
  for (const [text, tool] of [
    ['Built the backend using Java and spring.', 'spring'],
    ['Ran paid search using Google Ads and bing.', 'bing'],
  ]) {
    const later = factClaims(text);
    if (later.some(c => c.kind === 'tool' && c.value === tool)) {
      pass(`#4394 a lowercase -ing product after the first item is still a claim (${tool})`);
    } else {
      fail(`a lowercase -ing product after the first item was dropped: ${JSON.stringify(later)}`);
    }
  }

  // The "ai" half of the same report is evidence, not extraction. A source
  // that says AI as a word backs the claim, and one that never says it blocks
  // the same sentence. "AI-native" does not back it today, because
  // sourceContainsFact does not read a hyphen as a word boundary. That is a
  // separate question, and this test does not settle it. The title-cased
  // clause runs through verifyFacts too, which passes a source to
  // isLikelyTool, so the case rule is pinned on the path rendering uses.
  const aiSource = join(tmp, 'cv-ai.md');
  writeFileSync(aiSource, 'Uses agentic workflows daily. Built internal AI tooling for the sales team.');
  for (const word of ['building', 'Building']) {
    const aiText = `Uses agentic workflows daily, not just using AI, ${word} for it.`;
    const aiBacked = verifyFacts(aiText, { sourcePaths: [aiSource], configPath: config });
    const aiUnbacked = verifyFacts(aiText, { sourcePaths: [source], configPath: config });
    if (aiBacked.verdict === 'pass'
        && aiBacked.unsupportedFacts.length === 0
        && aiUnbacked.verdict === 'block'
        && aiUnbacked.unsupportedFacts.length === 1
        && aiUnbacked.unsupportedFacts[0].kind === 'tool'
        && aiUnbacked.unsupportedFacts[0].value === 'ai') {
      pass(`#4394 "not just using AI, ${word} for it" passes when the source says AI as a word and blocks when it does not`);
    } else {
      fail(`the AI claim was not decided by source evidence (${word}): ${JSON.stringify({ aiBacked, aiUnbacked })}`);
    }
  }

  const proseTools = factClaims('I worked with the team in London.');
  const contextualTool = factClaims('I built using React in production.');
  if (contextualTool.some(claim => claim.value === 'react')
      && proseTools.length === 0) {
    pass('tool extraction filters ordinary prose around technology names');
  } else {
    fail(`ordinary prose was extracted as a tool: ${JSON.stringify({ proseTools, contextualTool })}`);
  }

  const proseTitle = factClaims('The company was recognized as a Top Employer.');
  if (!proseTitle.some(claim => claim.kind === 'title')) {
    pass('ordinary as prose is not treated as a title claim');
  } else {
    fail(`ordinary prose produced a false title claim: ${JSON.stringify(proseTitle)}`);
  }

  // #3907 — "role:" or "title:" immediately followed by a bare capitalised
  // pronoun ("I") satisfied the old `[A-Z][\w/-]*` first-token class (the
  // `*` allows zero extra characters), so ordinary prose like a cover-letter
  // disclaimer was misread as a one-letter job title claim and blocked
  // rendering even though nothing false was ever asserted.
  const roleColonPronoun = factClaims(
    'I want to be direct about something important to this role: I do not have functional knowledge in X.',
  );
  if (!roleColonPronoun.some(claim => claim.kind === 'title')) {
    pass('#3907 "role: I" is not read as a one-letter title claim');
  } else {
    fail(`#3907 regression: "role: I ..." produced a false title claim: ${JSON.stringify(roleColonPronoun)}`);
  }

  const titleColonArticle = factClaims('Please review the role: A candidate should have strong communication skills.');
  if (!titleColonArticle.some(claim => claim.kind === 'title')) {
    pass('#3907 "role: A" is not read as a one-letter title claim');
  } else {
    fail(`#3907 regression: "role: A ..." produced a false title claim: ${JSON.stringify(titleColonArticle)}`);
  }

  // The #3907 fix must not make the gate blind to real title fabrication,
  // including short 2-letter acronym titles, which are common enough (VP,
  // PM, HR) that a naive "require 2+ letters, uppercase only" fix would have
  // broken them.
  const unsupportedAcronymTitle = verifyFacts('Title: VP of Sales, previously unrelated experience.', {
    sourcePaths: [source], configPath: config,
  });
  if (unsupportedAcronymTitle.verdict === 'block'
      && unsupportedAcronymTitle.unsupportedFacts.some(claim => claim.kind === 'title' && claim.value === 'vp of sales')) {
    pass('#3907 fix does not blind the gate to a fabricated acronym title (VP of Sales)');
  } else {
    fail(`#3907 fix broke acronym title detection: ${JSON.stringify(unsupportedAcronymTitle)}`);
  }

  const unsupportedRealTitle = verifyFacts('Title: Principal Engineer, previously unrelated experience.', {
    sourcePaths: [source], configPath: config,
  });
  if (unsupportedRealTitle.verdict === 'block'
      && unsupportedRealTitle.unsupportedFacts.some(claim => claim.kind === 'title' && claim.value === 'principal engineer')) {
    pass('#3907 fix still flags a genuinely unsupported title claim (Principal Engineer)');
  } else {
    fail(`#3907 fix regressed real title detection: ${JSON.stringify(unsupportedRealTitle)}`);
  }

  const boundary = verifyFacts('I am using Go and Google Cloud.', {
    sourcePaths: [source], configPath: config,
  });
  if (boundary.unsupportedFacts.some(claim => claim.kind === 'tool' && claim.value === 'go')) {
    pass('fact matching does not accept embedded substrings');
  } else {
    fail(`fact matching accepted an embedded substring: ${JSON.stringify(boundary)}`);
  }

  // #3639 — concrete false positives hit in one real session: ordinary
  // gerund/abstract-noun prose after a "using"/"with"/"in" trigger word was
  // extracted as a "tool" claim and blocked a truthful document. Each of
  // these must now produce NO tool claim at all.
  const falsePositiveCases = [
    ['gerund alone', 'Built this using diagnosing and resolving workflow friction.'],
    ['gerund + abstract-noun-suffix phrase', 'Built this using recurring HR and operations tasks.'],
    ['bare abstract noun', 'Built this using efficiency.'],
    ['stoplisted noun + abstract-noun-suffix phrase', 'Built this using feedback and improve delivery.'],
    ['three-word gerund-led phrase', 'Built this using improving on-time submission.'],
  ];
  for (const [label, text] of falsePositiveCases) {
    const found = factClaims(text).filter(claim => claim.kind === 'tool');
    if (found.length === 0) {
      pass(`#3639 false positive fixed: ${label}`);
    } else {
      fail(`#3639 false positive NOT fixed (${label}): ${JSON.stringify(found)}`);
    }
  }

  // Review regression: a word ending that looks like ordinary English is not
  // enough to discard a lowercase tool claim. Spring, Unity, and Processing
  // are real technology names and must remain subject to source verification.
  for (const tool of ['spring', 'unity', 'processing']) {
    const directClaims = factClaims(`Built this using ${tool}.`).filter(claim => claim.kind === 'tool');
    const unbacked = verifyFacts(`Built this using ${tool}.`, {
      sourcePaths: [source], configPath: config,
    });
    if (directClaims.some(claim => claim.value === tool)
        && unbacked.verdict === 'block'
        && unbacked.unsupportedFacts.some(claim => claim.kind === 'tool' && claim.value === tool)) {
      pass(`lowercase technology with prose-like suffix remains fail-closed: ${tool}`);
    } else {
      fail(`lowercase technology bypassed the fact gate: ${JSON.stringify({ tool, directClaims, unbacked })}`);
    }
  }

  writeFileSync(source, 'Built the workflow using delivery.');
  const sourceBackedCollision = verifyFacts('Built the workflow using delivery.', {
    sourcePaths: [source], configPath: config,
  });
  if (sourceBackedCollision.verdict === 'pass') {
    pass('source evidence overrides an exact prose-word collision');
  } else {
    fail(`source-backed lowercase tool collided with the prose filter: ${JSON.stringify(sourceBackedCollision)}`);
  }

  // The fix must not let a fabricated tool typed in lowercase evade
  // detection just by losing its capitalisation — the false-positive fix is
  // scoped to prose-shaped (gerund/abstract-noun) fragments only.
  const lowercaseFabricationStillCaught = verifyFacts('Shipped it using kubernetes and google cloud.', {
    sourcePaths: [source], configPath: config,
  });
  if (lowercaseFabricationStillCaught.verdict === 'block'
      && lowercaseFabricationStillCaught.unsupportedFacts.some(claim => claim.value === 'kubernetes')
      && lowercaseFabricationStillCaught.unsupportedFacts.some(claim => claim.value === 'google cloud')) {
    pass('#3639 fix does not open a lowercase-evasion bypass');
  } else {
    fail(`lowercase fabricated tools bypassed the fact gate after the #3639 fix: ${JSON.stringify(lowercaseFabricationStillCaught)}`);
  }

  // A genuinely fabricated, Title-Cased tool with no source backing must
  // still block — the shape check only ever ADDS a source-backed exemption,
  // it never removes the requirement for evidence.
  const capitalizedFabricationStillCaught = verifyFacts('Shipped it using Kubernetes and Terraform.', {
    sourcePaths: [source], configPath: config,
  });
  if (capitalizedFabricationStillCaught.verdict === 'block'
      && capitalizedFabricationStillCaught.unsupportedFacts.some(claim => claim.value === 'kubernetes')
      && capitalizedFabricationStillCaught.unsupportedFacts.some(claim => claim.value === 'terraform')) {
    pass('a fabricated Title-Cased tool with no source backing still blocks');
  } else {
    fail(`a fabricated Title-Cased tool bypassed the fact gate: ${JSON.stringify(capitalizedFabricationStillCaught)}`);
  }

  // A real lowercase tool name genuinely used and listed in the source must
  // still pass cleanly, even though it is neither Title-Cased nor numbered.
  writeFileSync(source, 'Senior Platform Engineer at Acme Labs. Built using React and Docker on kubernetes with n8n. Cut spend to $120k and closed a €90,000 deal.');
  const backedLowercaseTool = verifyFacts('Deployed the service using kubernetes and n8n.', {
    sourcePaths: [source], configPath: config,
  });
  if (backedLowercaseTool.verdict === 'pass') {
    pass('a source-backed lowercase tool name is not penalized for casing');
  } else {
    fail(`a source-backed lowercase tool name was blocked: ${JSON.stringify(backedLowercaseTool)}`);
  }

  // #4004 - `isLikelyTool()` accepts by default: a fragment that is neither
  // tool-shaped nor an exact source match is still asserted as a tool unless
  // one of its words happens to sit in `TOOL_PROSE_WORDS`. A tailoring run
  // that rewords a "using" sentence out of the CV's own vocabulary therefore
  // blocks the render of a document that asserts nothing false.
  writeFileSync(source, [
    'Regional Sales Manager at Northwind Supply.',
    'Reported on campaign performance and on coverage of the pipeline every week.',
    'Advised clients on solutions for print and digital channels.',
    'Grew the account through a consultative approach to selling.',
  ].join('\n'));
  const rewordedProse = [
    ['a reworded source phrase', 'Reported weekly using campaign performance and pipeline coverage.'],
    ['a noun phrase reassembled from the source', 'Advised clients using digital solutions.'],
    ['a gerund phrase from the source', 'Grew the account using consultative selling.'],
  ];
  for (const [label, target] of rewordedProse) {
    const result = verifyFacts(target, { sourcePaths: [source], configPath: config });
    if (result.verdict === 'pass' && !result.unsupportedFacts.some(claim => claim.kind === 'tool')) {
      pass(`#4004 prose built from the source's own words is not a tool claim: ${label}`);
    } else {
      fail(`#4004 ordinary prose blocked a truthful document (${label}): ${JSON.stringify(result)}`);
    }
  }

  // A name the source never mentions is still unverified, whatever its casing:
  // the source-vocabulary test above must not become a way to smuggle one in.
  const novelLowercaseTool = verifyFacts('Reported weekly using kubernetes.', {
    sourcePaths: [source], configPath: config,
  });
  if (novelLowercaseTool.verdict === 'block'
      && novelLowercaseTool.unsupportedFacts.some(claim => claim.kind === 'tool' && claim.value === 'kubernetes')) {
    pass('#4004 a lowercase name absent from the source still blocks');
  } else {
    fail(`#4004 opened a bypass for an unbacked lowercase tool: ${JSON.stringify(novelLowercaseTool)}`);
  }

  // Determiners are a closed grammatical class, so this one needs no source:
  // "that campaign" and "our playbook" are ordinary reference, not products.
  const determinerCases = [
    ['a demonstrative', 'Rebuilt the funnel using that campaign.'],
    ['a possessive', 'Ran the quarterly review using our playbook.'],
  ];
  for (const [label, text] of determinerCases) {
    const found = factClaims(text).filter(claim => claim.kind === 'tool');
    if (found.length === 0) {
      pass(`#4004 a determiner-led fragment is not a tool claim: ${label}`);
    } else {
      fail(`#4004 determiner-led prose was extracted as a tool (${label}): ${JSON.stringify(found)}`);
    }
  }

  // A determiner LATER in a list leads one fragment, not the whole capture.
  // The check ran on the raw capture before the split, so "React and our
  // playbook" lost React, and an unsupported "kubernetes" in that position
  // stopped being blocked at all. A determiner immediately after the trigger
  // is different and still drops the clause: that marks the trigger as
  // ordinary English ("worked with the team in London"), which the prose guard
  // above depends on.
  const mixedList = factClaims('Built with React and our playbook.').filter(claim => claim.kind === 'tool');
  if (mixedList.some(claim => claim.value === 'react')
      && !mixedList.some(claim => claim.value.includes('playbook'))) {
    pass('#4004 a determiner in one fragment does not discard its siblings');
  } else {
    fail(`#4004 a determiner-led fragment took the whole list with it: ${JSON.stringify(mixedList)}`);
  }

  const mixedListFailClosed = factClaims('Shipped it using kubernetes and our stack.').filter(claim => claim.kind === 'tool');
  if (mixedListFailClosed.some(claim => claim.value === 'kubernetes')) {
    pass('#4004 an unsupported name beside a determiner-led fragment is still claimed');
  } else {
    fail(`#4004 a determiner-led sibling suppressed a claim that must block: ${JSON.stringify(mixedListFailClosed)}`);
  }

  // A determiner can be the WHOLE fragment, not just its lead: the `for`
  // lookahead ends the capture at "that", and the split can leave one standing
  // alone. Requiring trailing whitespace missed both.
  const bareDeterminer = factClaims('Built this using that for the migration.').filter(claim => claim.kind === 'tool');
  if (bareDeterminer.length === 0) {
    pass('#4004 a determiner standing alone is not a tool claim');
  } else {
    fail(`#4004 a bare determiner was extracted as a tool: ${JSON.stringify(bareDeterminer)}`);
  }

  // The whole-clause drop is about PROSE triggers: a determiner after "using"
  // or "worked with" says the trigger is ordinary English. A determiner after
  // "Technologies:" says no such thing, because that trigger is a declaration
  // whatever follows it, so there the determiner taints only its own fragment.
  const declaredWithDeterminer = factClaims('Technologies: our playbook and React').filter(claim => claim.kind === 'tool');
  if (declaredWithDeterminer.some(claim => claim.value === 'react')
      && !declaredWithDeterminer.some(claim => claim.value.includes('playbook'))) {
    pass('#4004 a determiner in a declared list does not discard the list');
  } else {
    fail(`#4004 a declared technology was lost to a determiner sibling: ${JSON.stringify(declaredWithDeterminer)}`);
  }

  const declaredFailClosed = factClaims('Tech stack: our stack and kubernetes').filter(claim => claim.kind === 'tool');
  if (declaredFailClosed.some(claim => claim.value === 'kubernetes')) {
    pass('#4004 a declared list still yields the claim the gate must block');
  } else {
    fail(`#4004 a determiner sibling suppressed a declared claim: ${JSON.stringify(declaredFailClosed)}`);
  }

  // The other direction: an explicit declaration is still a declaration.
  const declaredTools = factClaims('Technologies: React, Postgres');
  if (declaredTools.some(claim => claim.kind === 'tool' && claim.value === 'react')
      && declaredTools.some(claim => claim.kind === 'tool' && claim.value === 'postgres')) {
    pass('#4004 a Technologies: list is still extracted');
  } else {
    fail(`#4004 lost a declared technology list: ${JSON.stringify(declaredTools)}`);
  }

  const builtWithTools = factClaims('Built with Django and Redis.');
  if (builtWithTools.some(claim => claim.kind === 'tool' && claim.value === 'django')
      && builtWithTools.some(claim => claim.kind === 'tool' && claim.value === 'redis')) {
    pass('#4004 a "built with" declaration is still extracted');
  } else {
    fail(`#4004 lost a "built with" declaration: ${JSON.stringify(builtWithTools)}`);
  }

  const delegatedSource = [
    'Sourced and directed vendor Acme Interactive through the WebGL build of an in-store kiosk.',
    'Built the internal deployment pipeline using Node.js.',
  ].join('\n');
  writeFileSync(source, delegatedSource);

  const escalatedText = 'Designed the interaction model and wrote the WebGL implementation for an in-store kiosk.';
  const escalatedClaims = delegatedAuthorshipClaims(escalatedText, delegatedSource);
  const escalated = verifyFacts(escalatedText, {
    sourcePaths: [source], configPath: config,
  });
  if (escalated.verdict === 'block'
      && escalatedClaims.some(claim => claim.kind === 'authorship' && claim.value.includes('wrote webgl implementation'))
      && escalated.unsupportedFacts.some(claim => claim.kind === 'authorship')) {
    pass('third-party implementation rewritten as direct authorship blocks');
  } else {
    fail(`delegated implementation was promoted to direct authorship: ${JSON.stringify({ escalatedClaims, escalated })}`);
  }

  const relativeClauseSource = [
    'Managed vendor Acme Interactive, which built the WebGL implementation for an in-store kiosk.',
    'Oversaw contractors who developed the onboarding automation in Node.js.',
  ].join('\n');
  const relativeClauseCases = [
    ['Wrote the WebGL implementation for an in-store kiosk.', 'vendor relative clause is treated as delegated execution'],
    ['Developed the onboarding automation in Node.js.', 'contractor relative clause is treated as delegated execution'],
  ];
  writeFileSync(source, relativeClauseSource);
  for (const [target, label] of relativeClauseCases) {
    const claims = delegatedAuthorshipClaims(target, relativeClauseSource);
    const result = verifyFacts(target, { sourcePaths: [source], configPath: config });
    if (claims.some(claim => claim.kind === 'authorship') && result.verdict === 'block') {
      pass(label);
    } else {
      fail(`${label} was accepted: ${JSON.stringify({ claims, result })}`);
    }
  }

  const attributionKept = verifyFacts('Directed vendor Acme Interactive through the WebGL build of an in-store kiosk.', {
    sourcePaths: [source], configPath: config,
  });
  if (attributionKept.verdict === 'pass'
      && !attributionKept.unsupportedFacts.some(claim => claim.kind === 'authorship')) {
    pass('a rewrite that keeps third-party attribution passes');
  } else {
    fail(`preserved vendor attribution was blocked: ${JSON.stringify(attributionKept)}`);
  }

  const unrelatedDirectWork = verifyFacts('Built the internal deployment pipeline using Node.js.', {
    sourcePaths: [source], configPath: config,
  });
  if (unrelatedDirectWork.verdict === 'pass'
      && !unrelatedDirectWork.unsupportedFacts.some(claim => claim.kind === 'authorship')) {
    pass('unrelated source-backed direct work is not matched to delegated work');
  } else {
    fail(`source-backed direct work was blocked: ${JSON.stringify(unrelatedDirectWork)}`);
  }

  const ambiguousSource = 'Directed vendor Acme Interactive through the WebGL build and wrote the kiosk integration layer.';
  const ambiguous = delegatedAuthorshipClaims('Wrote the kiosk integration layer.', ambiguousSource);
  if (ambiguous.length === 0) {
    pass('mixed direct and delegated source statements fail open');
  } else {
    fail(`ambiguous mixed-authorship source was blocked: ${JSON.stringify(ambiguous)}`);
  }

  const separateDirectEvidence = [
    'Directed vendor Acme Interactive through the WebGL build of an in-store kiosk.',
    'Wrote the WebGL implementation for an in-store kiosk prototype.',
  ].join('\n');
  const directlySupported = delegatedAuthorshipClaims(
    'Wrote the WebGL implementation for an in-store kiosk prototype.',
    separateDirectEvidence,
  );
  if (directlySupported.length === 0) {
    pass('separate direct-work evidence wins over overlapping delegated work');
  } else {
    fail(`explicit direct-work evidence was ignored: ${JSON.stringify(directlySupported)}`);
  }

  const integrationLayer = 'Built the kiosk integration layer.';
  for (const direct of [
    'I built the kiosk login layer.',
    'I built the kiosk login layer and wrote integration tests.',
  ]) {
    writeFileSync(source, `${direct} Teammates implemented the kiosk integration layer.`);
    const result = verifyFacts(integrationLayer, { sourcePaths: [source], configPath: config });
    if (result.verdict === 'block' && result.unsupportedFacts.some(claim => claim.kind === 'authorship')) {
      pass('related direct work cannot verify a different team contribution');
    } else {
      fail(`related direct work verified a different team contribution: ${JSON.stringify(result)}`);
    }
  }

  const teammateAuthorship = 'Teammates built the kiosk integration layer.';
  writeFileSync(source, `I built the kiosk integration layer. ${teammateAuthorship}`);
  const authorshipCheck = target => verifyFacts(target, { sourcePaths: [source], configPath: config });
  if (authorshipCheck('Built the integration layer for the kiosk.').verdict === 'pass') {
    pass('reordered terms in one direct predicate still support the same work item');
  } else fail('a reordered object lost its direct evidence');

  for (const negated of [
    'I never built the kiosk integration layer.',
    'I had not personally built the kiosk integration layer.',
    'I hadn’t built the kiosk integration layer.',
    'I built the login screen but never built the kiosk integration layer.',
  ]) {
    writeFileSync(source, `I built the login screen. ${teammateAuthorship}`);
    const targetResult = authorshipCheck(negated);
    writeFileSync(source, `${negated} ${teammateAuthorship}`);
    if (!targetResult.unsupportedFacts.some(c => c.kind === 'authorship')
        && authorshipCheck(integrationLayer).unsupportedFacts.some(c => c.kind === 'authorship')) {
      pass(`negation is preserved in the target and the direct-evidence source: ${negated}`);
    } else fail(`a negated predicate was read as affirmative: ${negated}`);
  }
  writeFileSync(source, `I built the login screen but did not build the kiosk integration layer. ${teammateAuthorship}`);
  if (authorshipCheck('Built the login screen.').verdict === 'pass'
      && authorshipCheck('I never built the login screen but independently built the kiosk integration layer.').unsupportedFacts.some(c => c.kind === 'authorship')) {
    pass('negation affects only its own predicate');
  } else fail('negation affected a coordinated affirmative predicate');

  // Retired claims in an HTML comment must never be the evidence in --json.
  writeFileSync(source, [
    '- Supported the migration.',
    '<!-- Retired: led the migration, cutting latency by 40%.',
    'The early draft also claimed 20%. -->',
    '- Cut latency by 20%.',
  ].join('\n'));
  const checkEvidence = target => verifyFacts(target, {
    sourcePaths: [source], configPath: config, evidence: true,
  });
  const retired = checkEvidence('Led the migration, cutting latency by 40%.');
  const visible = checkEvidence('Cut latency by 20%.');
  if (retired.invented.includes('40%') && visible.verdict === 'pass'
      && visible.evidence.some(entry => entry.value === '20%' && entry.line === 4)) {
    pass('hidden claims cannot support metrics and visible evidence keeps its line number');
  } else fail('a comment backed a retired claim or moved visible evidence');

  const htmlSource = join(tmp, 'evidence.html');
  writeFileSync(htmlSource, '<p>Teammates built the kiosk integration layer.</p><!-- Cut latency by 44%. -->');
  const htmlCheck = target => verifyFacts(target, { sourcePaths: [htmlSource], configPath: config });
  if (htmlCheck('Cut latency by 44%.').invented.includes('44%')
      && htmlCheck('Built the kiosk integration layer.').unsupportedFacts.some(c => c.kind === 'authorship')) {
    pass('HTML sources exclude comments and keep visible team attribution');
  } else fail('HTML source evidence was misread');

  writeFileSync(htmlSource, [
    '<script>const marker = "<!--"; const example = "Cut latency by 88%.";</script>',
    '<style>p::before { content: "<!--"; }</style>',
    '<p>Cut latency by 33%.</p>',
    '<!-- <script>Cut latency by 77%. -->',
    '<p>Cut memory usage by 41%.</p>',
  ].join('\n'));
  const afterScript = verifyFacts('Cut latency by 33%.', {
    sourcePaths: [htmlSource], configPath: config, evidence: true,
  });
  if (afterScript.verdict === 'pass' && afterScript.evidence.some(entry => entry.value === '33%' && entry.line === 3)
      && htmlCheck('Cut latency by 77%.').invented.includes('77%')
      && htmlCheck('Cut latency by 88%.').invented.includes('88%')
      && htmlCheck('Cut memory usage by 41%.').verdict === 'pass') {
    pass('HTML scripts, styles, and comments cannot hide later visible evidence');
  } else fail('literal HTML comment markers in scripts or styles erased visible evidence');

  const texSource = join(tmp, 'evidence.tex');
  writeFileSync(texSource, String.raw`\begin{document}
Documented the literal marker <!-- in the migration guide.
Cut latency by 33\%.
\end{document}`);
  if (verifyFacts('Cut latency by 33%.', { sourcePaths: [texSource], configPath: config }).verdict === 'pass') {
    pass('literal HTML comment markers in TeX leave later evidence intact');
  } else fail('TeX evidence was treated as an HTML comment');

  const directClaim = 'Fine-tuned ResNet-50 to 91.0% accuracy.';
  for (const subject of [
    'Teammates', 'A teammate', 'The team', 'Our team', 'My team',
    'The engineering team', 'Our cross-functional product team', 'The in-house engineering team',
  ]) {
    const teamLine = `- ${subject} fine-tuned a ResNet-50 model to 91.0% validation accuracy.`;
    const ownLine = '- User role: built the logistic-regression baseline.';
    writeFileSync(source, [teamLine, ownLine].join('\n'));
    if (checkEvidence(directClaim).unsupportedFacts.some(claim => claim.kind === 'authorship')
        && checkEvidence(teamLine).verdict === 'pass'
        && checkEvidence('Built the logistic-regression baseline.').verdict === 'pass') {
      pass(`work attributed to "${subject}" is distinct from the candidate’s own role`);
    } else fail(`incorrect attribution for "${subject}"`);

  }
  for (const prefix of ['•', '‣', '◦', '⁃', '∙', '-', '*', '+', '1)', '12.']) {
    const teamWork = `${prefix} Teammates also independently built the kiosk integration layer.`;
    writeFileSync(source, teamWork + ' I built the login screen.');
    if (checkEvidence('Built the kiosk integration layer.').unsupportedFacts.some(c => c.kind === 'authorship')
        && checkEvidence(teamWork).verdict === 'pass'
        && checkEvidence('Built the login screen.').verdict === 'pass') {
      pass(`team attribution survives the ${prefix} list marker and intervening adverbs`);
    } else fail(`lost attribution after ${prefix} or an adverb`);
  }
  writeFileSync(source, '- Teammates built the kiosk integration layer.');
  if (checkEvidence('Built the kiosk integration layer.').verdict === 'block') {
    pass('matching the team work verbatim does not prove individual authorship');
  } else fail('verbatim quotation incorrectly backed a direct claim');
  writeFileSync(source, '- Teammates built the kiosk integration layer, while I built the kiosk integration layer prototype.');
  if (checkEvidence('Built the kiosk integration layer prototype.').verdict === 'pass') {
    pass('independent candidate evidence in another clause takes precedence');
  } else fail('explicit direct evidence was overlooked');

  for (const mixed of [
    'Teammates built the kiosk integration layer and I built the login screen.',
    'I built the login screen but teammates built the kiosk integration layer.',
    'I built the login screen and our team built the kiosk integration layer.',
    'I built the login screen while the engineering team built the kiosk integration layer.',
  ]) {
    writeFileSync(source, mixed);
    if (checkEvidence('Built the login screen.').verdict === 'pass'
        && checkEvidence('Built the kiosk integration layer.').verdict === 'block') {
      pass('conjoined individual and teammate clauses retain their subjects');
    } else fail('conjoined clauses assigned the wrong author');
  }

  for (const mixed of [
    'I built the login screen with teammates who built the kiosk integration layer.',
    'I built the login screen alongside our engineering team, which also built the kiosk integration layer.',
  ]) {
    writeFileSync(source, mixed);
    if (checkEvidence('Built the login screen.').verdict === 'pass'
        && checkEvidence('Built the kiosk integration layer.').unsupportedFacts.some(c => c.kind === 'authorship')
        && checkEvidence(mixed).verdict === 'pass') {
      pass('relative team clauses retain attribution in evidence and claims');
    } else fail(`relative team work was assigned to the wrong author: ${mixed}`);
  }

  for (const subject of ['Alex Team', 'The engineer on the team']) {
    writeFileSync(source, `${subject} built the kiosk integration layer. Our engineering team built the kiosk integration layer.`);
    if (checkEvidence('Built the kiosk integration layer.').verdict === 'pass') {
      pass(`individual work by "${subject}" still supports direct authorship`);
    } else fail(`individual author "${subject}" was treated as a team`);
  }

  writeFileSync(source, 'I built the login screen. Teammates implemented the kiosk integration layer.');
  const coordinated = checkEvidence('Built the login screen and implemented the kiosk integration layer.');
  if (coordinated.unsupportedFacts.some(c => c.kind === 'authorship' && c.value.includes('kiosk'))
      && !coordinated.unsupportedFacts.some(c => c.kind === 'authorship' && c.value.includes('login'))
      && checkEvidence('Our team built the login screen and implemented the kiosk integration layer.').verdict === 'pass') {
    pass('each coordinated claim keeps its object and inherited subject');
  } else fail('coordinated authorship claims were attributed to the wrong party');

  // Scope-verb inflation and unsourced adoption claims (#3685), end to end
  // through verifyFacts and its real source files. Both cases below were passed
  // by the gate in a real run and had to be caught by hand.
  const scopeSource = join(tmp, 'scope-cv.md');
  writeFileSync(scopeSource, [
    'Contributed to the migration to a service architecture.',
    'Implemented the ingest pipeline for the analytics team.',
  ].join('\n'));

  const inflatedScope = verifyFacts('Led the migration to a service architecture.', {
    sourcePaths: [scopeSource], configPath: config,
  });
  const scopeClaim = inflatedScope.unsupportedFacts.find(claim => claim.kind === 'scope');
  // Which line was picked is the assertion, not its exact punctuation:
  // factStatements keeps a statement's own trailing period when a line break
  // supplied the delimiter, so pinning the full string would be brittle for a
  // reason unrelated to this check.
  if (inflatedScope.verdict === 'block'
      && scopeClaim
      && scopeClaim.sourceLine.includes('Contributed to the migration')
      && !scopeClaim.sourceLine.includes('ingest')) {
    pass('an upgraded scope verb blocks and names the source line');
  } else {
    fail(`scope inflation was not blocked: ${JSON.stringify(inflatedScope)}`);
  }

  const truthfulScope = verifyFacts('Implemented the ingest pipeline for the analytics team.', {
    sourcePaths: [scopeSource], configPath: config,
  });
  if (truthfulScope.verdict === 'pass'
      && !truthfulScope.unsupportedFacts.some(claim => claim.kind === 'scope')) {
    pass('a bullet whose source carries the same verb passes');
  } else {
    fail(`a truthful scope claim was blocked: ${JSON.stringify(truthfulScope)}`);
  }

  // "worked on" is the participation wording #3685 names beside "contributed
  // to". Reading it as no-evidence let every stronger rewrite of it through.
  const workedOnSource = join(tmp, 'worked-on-cv.md');
  writeFileSync(workedOnSource, 'Worked on the migration.\nWorked at Acme Labs as a Platform Engineer.');
  const workedOn = verifyFacts('Led the migration.', {
    sourcePaths: [workedOnSource], configPath: config,
  });
  if (workedOn.verdict === 'block'
      && workedOn.unsupportedFacts.some(claim => claim.kind === 'scope' && claim.value === 'led the migration')) {
    pass('a stronger verb over a "worked on" source blocks');
  } else {
    fail(`scope inflation over "worked on" was accepted: ${JSON.stringify(workedOn)}`);
  }

  // Employment wording is not a scope claim, so it must not become the weaker
  // side of a comparison for anything it shares a noun with.
  const employmentOnly = join(tmp, 'employment-cv.md');
  writeFileSync(employmentOnly, 'Worked at Acme Labs on the billing migration.');
  const employment = verifyFacts('Led the billing migration.', {
    sourcePaths: [employmentOnly], configPath: config,
  });
  if (!employment.unsupportedFacts.some(claim => claim.kind === 'scope')) {
    pass('"worked at" is not treated as scope evidence');
  } else {
    fail(`employment wording was read as scope evidence: ${JSON.stringify(employment)}`);
  }

  // A verb binds to its own work item. The strong half of a compound source
  // sentence must not vouch for the weak half.
  const compoundSource = join(tmp, 'compound-cv.md');
  writeFileSync(compoundSource, 'Contributed to the billing migration and led the payments rewrite.');
  const compoundWeak = verifyFacts('Led the billing migration.', {
    sourcePaths: [compoundSource], configPath: config,
  });
  const compoundStrong = verifyFacts('Led the payments rewrite.', {
    sourcePaths: [compoundSource], configPath: config,
  });
  if (compoundWeak.unsupportedFacts.some(claim => claim.kind === 'scope')
      && !compoundStrong.unsupportedFacts.some(claim => claim.kind === 'scope')) {
    pass('a compound source binds each verb to its own work item');
  } else {
    fail(`compound source scoping is wrong: ${JSON.stringify({ compoundWeak, compoundStrong })}`);
  }

  // The source tier comes from the verb its clause opens with. A verb outside
  // the table, or a title, cannot be ranked, so it supports the claim.
  const unrankedCases = [
    ['Built the billing platform.', 'Developed the billing platform.', 'an unranked source verb supports a tier-2 claim'],
    ['Led the payments rewrite.', 'Managed the payments rewrite.', 'an unranked source verb supports a tier-3 claim'],
    ['Built the customer support dashboard.', 'Developed the customer support dashboard.', 'a tier word inside the object is not the source verb'],
    ['Led the onboarding platform team.', 'Customer Support Lead for the onboarding platform.', 'a title in the source supports the claim'],
  ];
  const unrankedSource = join(tmp, 'unranked-cv.md');
  for (const [target, sourceLine, label] of unrankedCases) {
    writeFileSync(unrankedSource, sourceLine);
    const result = verifyFacts(target, { sourcePaths: [unrankedSource], configPath: config });
    if (!result.unsupportedFacts.some(claim => claim.kind === 'scope')) {
      pass(label);
    } else {
      fail(`${label}, but it blocked: ${JSON.stringify(result)}`);
    }
  }

  // The other direction. A heading names the work item without a verb, and a
  // first-person source still opens with its verb after the pronoun.
  const stillWeakerCases = [
    ['### Billing migration\n\n- Contributed to the billing migration.', 'a heading that names the work item does not vouch for it'],
    ['I contributed to the billing migration.', 'a first-person source keeps its verb tier'],
  ];
  for (const [sourceText, label] of stillWeakerCases) {
    writeFileSync(unrankedSource, sourceText);
    const result = verifyFacts('Led the billing migration.', { sourcePaths: [unrankedSource], configPath: config });
    if (result.unsupportedFacts.some(claim => claim.kind === 'scope' && claim.value === 'led the billing migration')) {
      pass(label);
    } else {
      fail(`${label}, but the inflated claim passed: ${JSON.stringify(result)}`);
    }
  }

  // The scope and adoption word lists are English. On another language the
  // checks do not run, and coverage says so instead of reporting a clean pass.
  const englishSource = join(tmp, 'english-cv.md');
  writeFileSync(englishSource, 'Contributed to the billing migration for the payments team.');
  const germanSource = join(tmp, 'german-cv.md');
  writeFileSync(germanSource, 'Mitarbeit an der Migration der Abrechnung für das Team und die Kunden.');
  const languageCases = [
    ['Lideré la migración de facturación para el equipo de pagos.', englishSource, 'a non-English document is reported as not checked'],
    ['Led the billing migration.', germanSource, 'non-English sources are reported as not checked'],
  ];
  for (const [target, sourcePath, label] of languageCases) {
    const result = verifyFacts(target, { sourcePaths: [sourcePath], configPath: config });
    if (result.verdict === 'warn'
        && result.coverage?.reason === 'scope-not-checked'
        && !result.unsupportedFacts.some(claim => claim.kind === 'scope')) {
      pass(label);
    } else {
      fail(`${label}, but got: ${JSON.stringify(result)}`);
    }
  }

  // Simplified Chinese has its own profile (#5290), so a Chinese CV checked
  // against a Chinese cv.md is read. Any other pairing keeps the warning: a
  // Chinese CV with an English cv.md, and Traditional Chinese or Japanese,
  // which have no profile.
  const zhSource = join(tmp, 'zh-cv.md');
  writeFileSync(zhSource, '## 工作经历\n- 参与了计费系统迁移，协助完成数据库切换。\n- 贡献了内部工具的部分功能。\n');
  const zhResult = verifyFacts(
    '<html lang="zh-CN"><body><ul><li>主导了计费系统迁移，独立完成数据库切换。</li>'
      + '<li>从零搭建内部工具，被全公司采用，服务日活十万用户。</li></ul></body></html>',
    { sourcePaths: [zhSource], configPath: config },
  );
  const zhScope = zhResult.unsupportedFacts.filter(claim => claim.kind === 'scope').map(claim => claim.value);
  if (zhResult.verdict === 'block'
      && !zhResult.coverage
      && ['主导了计费系统迁移', '独立完成数据库切换', '从零搭建内部工具'].every(value => zhScope.includes(value))
      && zhResult.advisoryFacts.some(claim => claim.kind === 'adoption' && claim.value === '被全公司采用')) {
    pass('a Chinese CV against a Chinese source is checked for scope and adoption');
  } else {
    fail(`the Chinese scope check did not run: ${JSON.stringify(zhResult)}`);
  }
  const zhTruthful = verifyFacts('<ul><li>参与计费系统的迁移，协助数据库切换。</li></ul>', { sourcePaths: [zhSource], configPath: config });
  if (zhTruthful.verdict === 'pass') {
    pass('a Chinese CV that keeps the source verbs passes');
  } else {
    fail(`a truthful Chinese CV did not pass: ${JSON.stringify(zhTruthful)}`);
  }
  const hantSource = join(tmp, 'zh-hant-cv.md');
  writeFileSync(hantSource, '- 參與了計費系統遷移，協助完成資料庫切換。');
  const jaSource = join(tmp, 'ja-cv.md');
  writeFileSync(jaSource, '- 請求システムの移行に参加しました。');
  const zhLanguageCases = [
    ['主导了计费系统迁移。', englishSource, 'a Chinese document with an English source is reported as not checked'],
    ['Led the billing migration.', zhSource, 'an English document with a Chinese source is reported as not checked'],
    ['主導了計費系統遷移。', hantSource, 'Traditional Chinese is reported as not checked'],
    ['請求システムの移行を主導しました。', jaSource, 'Japanese is reported as not checked'],
  ];
  for (const [target, sourcePath, label] of zhLanguageCases) {
    const result = verifyFacts(target, { sourcePaths: [sourcePath], configPath: config });
    if (result.coverage?.reason === 'scope-not-checked'
        && result.verdict !== 'pass'
        && !result.unsupportedFacts.some(claim => claim.kind === 'scope')) {
      pass(label);
    } else {
      fail(`${label}, but got: ${JSON.stringify(result)}`);
    }
  }

  // A line that opens with the adjective "Driven" asserts no ownership.
  const drivenSource = join(tmp, 'driven-cv.md');
  writeFileSync(drivenSource, 'Contributed to billing systems.');
  const drivenAdjective = verifyFacts('Driven backend engineer focused on billing systems.', {
    sourcePaths: [drivenSource], configPath: config,
  });
  if (!drivenAdjective.unsupportedFacts.some(claim => claim.kind === 'scope')) {
    pass('a leading "Driven" adjective is not a scope verb');
  } else {
    fail(`"Driven" as an adjective was read as an ownership claim: ${JSON.stringify(drivenAdjective)}`);
  }

  const unsourcedAdoption = verifyFacts('Built internal tooling used daily across the engineering org.', {
    sourcePaths: [scopeSource], configPath: config,
  });
  // A warning, not a block: the phrase list cannot see every way a source
  // states reach, and a block would get a true bullet rewritten.
  if (unsourcedAdoption.verdict === 'warn'
      && unsourcedAdoption.advisoryFacts.some(claim => claim.kind === 'adoption' && claim.value === 'used daily')
      && !unsourcedAdoption.unsupportedFacts.some(claim => claim.kind === 'adoption')) {
    pass('an adoption claim absent from every source warns');
  } else {
    fail(`an unsourced adoption claim was accepted: ${JSON.stringify(unsourcedAdoption)}`);
  }

  const orgWide = verifyFacts('Rolled the linter out organization-wide.', {
    sourcePaths: [scopeSource], configPath: config,
  });
  if (orgWide.verdict === 'warn'
      && orgWide.advisoryFacts.some(claim => claim.kind === 'adoption' && claim.value === 'organization-wide')) {
    pass('the spelled-out organization-wide claim warns');
  } else {
    fail(`organization-wide bypassed the gate: ${JSON.stringify(orgWide)}`);
  }

  // The source side is a lemma, so a truthful CV that paraphrases its own
  // source is not punished for the rewording.
  const paraphrased = join(tmp, 'paraphrase-cv.md');
  writeFileSync(paraphrased, 'Three teams adopted the tool. The rollout went across the whole company.');
  const paraphrase = verifyFacts('Adopted by 3 teams. Rolled out company-wide.', {
    sourcePaths: [paraphrased], configPath: config,
  });
  if (!paraphrase.advisoryFacts.some(claim => claim.kind === 'adoption')) {
    pass('a source that words its adoption differently still supports the claim');
  } else {
    fail(`a paraphrased adoption claim was blocked: ${JSON.stringify(paraphrase)}`);
  }

  const sourcedAdoption = join(tmp, 'adoption-cv.md');
  writeFileSync(sourcedAdoption, 'Implemented the ingest pipeline, used daily by the analytics team.');
  const adoptionAllowed = verifyFacts('Implemented the ingest pipeline, used daily by the analytics team.', {
    sourcePaths: [sourcedAdoption], configPath: config,
  });
  if (adoptionAllowed.verdict === 'pass'
      && !adoptionAllowed.advisoryFacts.some(claim => claim.kind === 'adoption')) {
    pass('a source-backed adoption claim passes');
  } else {
    fail(`a source-backed adoption claim was blocked: ${JSON.stringify(adoptionAllowed)}`);
  }

  // A scope block names the weaker source and gives the exact allow_facts value.
  let scopeError = '';
  try {
    assertFacts('Led the migration to a service architecture.', { sourcePaths: [scopeSource], configPath: config });
  } catch (err) {
    scopeError = err.message;
  }
  if (scopeError.includes('weaker verb')
      && scopeError.includes('add "led the migration to a service architecture" to allow_facts')) {
    pass('a scope block says the source is weaker and gives the allow_facts value');
  } else {
    fail(`scope block message is missing the reason or the allow_facts value: ${JSON.stringify(scopeError)}`);
  }

  // allow_facts is the existing escape hatch for a verified exception, and it
  // has to reach the new kinds too or the only way past a false positive is to
  // reword the CV.
  const allowConfig = join(tmp, 'cv-facts-allow.json');
  writeFileSync(allowConfig, JSON.stringify({
    allow_metrics: [], allow_facts: ['led the migration to a service architecture'], forbidden_phrases: [],
  }));
  const allowed = verifyFacts('Led the migration to a service architecture.', {
    sourcePaths: [scopeSource], configPath: allowConfig,
  });
  if (!allowed.unsupportedFacts.some(claim => claim.kind === 'scope')) {
    pass('allow_facts exempts a verified scope claim');
  } else {
    fail(`allow_facts did not reach the scope check: ${JSON.stringify(allowed)}`);
  }

  // generate-pdf.mjs normalizes the document before the gate reads it, and cv.md
  // keeps its glyphs: a title copied verbatim must still pass (#6352).
  const atsSource = join(tmp, 'ats-cv.md');
  const roleWarnings = (sourceRole, printedRole) => {
    writeFileSync(atsSource, `### Acme \u2014 ${sourceRole}\n`);
    return verifyFacts(`<div class="job-role">${printedRole}</div>`, {
      sourcePaths: [atsSource], configPath: config,
    }).advisoryFacts.map(claim => claim.value);
  };
  for (const [glyph, sourceRole, printedRole] of [
    ['right arrow', 'Technical Writer \u2192 Senior Technical Writer', 'Technical Writer to Senior Technical Writer'],
    ['left arrow', 'Writer \u2190 Editor', 'Writer from Editor'],
    ['em dash', 'Staff Engineer \u2014 Platform', 'Staff Engineer - Platform'],
    ['en dash', 'Staff Engineer \u2013 Platform', 'Staff Engineer - Platform'],
    ['middot', 'Staff Engineer \u00B7 Platform', 'Staff Engineer | Platform'],
    ['bullet', 'Staff Engineer \u2022 Platform', 'Staff Engineer | Platform'],
    ['smart quote', 'Director of Devs\u2019 Tools', "Director of Devs' Tools"],
  ]) {
    const warnings = roleWarnings(sourceRole, printedRole);
    if (warnings.length === 0) {
      pass(`a title with a ${glyph} in cv.md matches its ATS-normalized form`);
    } else {
      fail(`${glyph} title read as unsourced: ${JSON.stringify(warnings)}`);
    }
  }
  const verbatim = roleWarnings('Technical Writer \u2192 Senior Technical Writer', 'Technical Writer \u2192 Senior Technical Writer');
  if (verbatim.length === 0) {
    pass('a title still carrying the arrow matches too (verify-cv-facts.mjs run on its own)');
  } else {
    fail(`arrow title read as unsourced: ${JSON.stringify(verbatim)}`);
  }
  const inflated = roleWarnings('Technical Writer \u2192 Senior Technical Writer', 'Technical Writer to Chief Technical Writer');
  if (inflated.length === 1) {
    pass('folding the glyphs does not let a different title through');
  } else {
    fail(`inflated title not flagged: ${JSON.stringify(inflated)}`);
  }
  writeFileSync(atsSource, '### Acme\u2014Staff Engineer\n');
  const glued = verifyFacts('<div class="job-role">Staff Engineer</div>', {
    sourcePaths: [atsSource], configPath: config,
  }).advisoryFacts;
  if (glued.length === 0) {
    pass('an unspaced dash still separates the employer from the title');
  } else {
    fail(`title after an unspaced dash read as unsourced: ${JSON.stringify(glued)}`);
  }
  writeFileSync(atsSource, '### Certification\u2014AWS Certified Developer \u2013 Associate\n');
  const gluedAndFolded = verifyFacts('<div class="job-role">AWS Certified Developer - Associate</div>', {
    sourcePaths: [atsSource], configPath: config,
  }).advisoryFacts;
  if (gluedAndFolded.length === 0) {
    pass('an unspaced dash still separates a title that needs folding');
  } else {
    fail(`folded title after an unspaced dash read as unsourced: ${JSON.stringify(gluedAndFolded)}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
