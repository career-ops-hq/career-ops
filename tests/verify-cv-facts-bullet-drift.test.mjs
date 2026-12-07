// #1411: a rendered bullet that keeps its source's keywords but changes what
// the candidate did ("Used Kafka" -> "Led a Kafka migration") is anchored to
// its source bullet and blocked unless every edit is an allowed one.
import { pass, fail, NODE, ROOT } from './helpers.mjs';
import { assertFacts, bulletDriftClaims, driftClaimAdvice, printAdvisoryFacts, verifyFacts } from '../verify-cv-facts.mjs';
import { spawnSync } from 'child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

console.log('\nBullet drift gate (#1411)');

const SOURCE = `# Jane Doe

## Experience

### Acme Corp
**Senior Software Engineer**

- Used Kafka for event ingestion in the billing service
- Supported the pricing team on the 2024 repricing analysis
- Reviewed pull requests for the payments service
- Built a Python ETL pipeline for finance reporting
- Led the migration of reporting to Snowflake
- Sourced and directed vendor Acme Interactive through the WebGL build of an in-store kiosk

### Globex
- Led hiring for the data team
`;

const ul = (...items) => `<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>`;
const drift = (target, options) => bulletDriftClaims(target, SOURCE, options);
const check = (name, ok, detail) => (ok ? pass(name) : fail(`${name}: ${JSON.stringify(detail)}`));

// Escalations the existing verb lists do not hold.
for (const [bullet, word] of [
  ['Led a Kafka migration for the billing service', 'led'],
  ['Spearheaded the 2024 repricing analysis', 'spearheaded'],
  ['Rebuilt the payments service', 'rebuilt'],
  ['Architected the Kafka event platform for billing', 'architected'],
]) {
  const claims = drift(ul(bullet));
  check(`blocks "${word}" over its source bullet's verb`,
    claims.length === 1 && claims[0].kind === 'drift' && claims[0].added.includes(word), claims);
}

// A bullet that opens with a defined term names the work: "Learning" in
// "Learning Management System (LMS)" is part of a name, not a verb.
const LMS_SOURCE = '- Took ownership of the failing outsourced migration to ASP.NET, diagnosed and resolved critical issues, stabilized the platform, and successfully delivered the upgraded system.\n';
const lms = bulletDriftClaims(ul('<strong>Learning Management System (LMS) migration,</strong> took ownership of the failing outsourced migration to ASP.NET, diagnosed and resolved critical issues, stabilized the platform and delivered the upgraded system.'), LMS_SOURCE);
check('a defined term with its acronym is not read as an opening verb', lms.length === 0, lms);
const lmsDrift = bulletDriftClaims(ul('Learning Management System (LMS) migration, rebuilt the platform and delivered the upgraded system'), LMS_SOURCE);
check('the clauses after a defined term are still checked',
  lmsDrift.length === 1 && lmsDrift[0].added.includes('rebuilt') && !lmsDrift[0].added.includes('learning'), lmsDrift);
for (const bullet of ['Building Kafka pipelines for event ingestion in the billing service', 'Building Kafka Pipelines (KP) for event ingestion in the billing service']) {
  const claims = drift(ul(bullet));
  check(`an -ing verb before a name that is not a defined term still counts ("${bullet.slice(0, 30)}...")`,
    claims.length === 1 && claims[0].added.includes('building'), claims);
}

const kafka = drift(ul('Led a Kafka migration for the billing service'))[0];
check('quotes the anchored source bullet, not the whole source',
  kafka?.sourceLine === 'Used Kafka for event ingestion in the billing service', kafka);

// "Led hiring for the data team" is a different entry: its verb must not vouch.
check('a verb from another entry does not vouch for this bullet',
  drift(ul('Led a Kafka migration for the billing service')).length === 1, null);

// heathernew09's case from the thread: directed a vendor -> wrote it yourself.
const vendor = drift(ul('Designed the interaction model and wrote the WebGL implementation for an in-store kiosk'));
check('a later clause\'s verb is checked too (vendor -> "wrote")',
  vendor.length === 1 && vendor[0].added.includes('designed') && vendor[0].added.includes('wrote'), vendor);

// Allowed edits: inflection, reorder, deletion, nominalisation, function words,
// and keyword injection outside predicate position.
for (const bullet of [
  'Built Python ETL pipelines powering finance reporting',
  'Building reliable Python ETL pipelines for finance and FP&amp;A reporting',
  'Led Snowflake migration of reporting',
  'Migrated reporting to Snowflake',
  'Uses Kafka for billing service event ingestion',
  'Built a Python ETL pipeline in Python, Airflow and dbt for finance reporting',
  'Reviewed pull requests',
]) {
  const claims = drift(ul(bullet));
  check(`allows a truthful rewrite: "${bullet}"`, claims.length === 0, claims);
}

check('a leading label is not read as the verb',
  drift(ul('Billing: Used Kafka for event ingestion in the billing service')).length === 0, null);
check('the verb after a leading label is still checked',
  drift(ul('Billing: Led a Kafka migration for the billing service')).length === 1, null);
check('a verb that opens the label is still checked',
  drift(ul('Led the Kafka ingestion for billing: event service')).length === 1, null);
check('-ing list nouns in later clauses are not read as verbs',
  drift(ul('Built a Python ETL pipeline for finance, marketing and engineering reporting')).length === 0, null);
// Review on #6630: a later clause opening with a regular "-ed" word is
// ambiguous. Before a noun it warns; before a determiner, or as an irregular
// past form, it is a verb and blocks.
{
  const [adjective] = drift(ul('Built Python ETL pipelines for finance and automated reporting'));
  check('"and automated reporting" warns instead of blocking',
    adjective?.blocking === false && adjective.added.includes('automated'), adjective);
  const [related] = drift(ul('Built a Python ETL pipeline for finance and related to billing'));
  check('"and related to billing" warns instead of blocking', related?.blocking === false, related);
  const [verb] = drift(ul('Built a Python ETL pipeline for finance reporting and managed the vendors'));
  check('"and managed the vendors" still blocks', verb?.blocking === true, verb);
}
// Review on #6630: an irregular participle or noun opening a later clause is
// ambiguous like a regular "-ed" word; a simple past still blocks.
{
  const src = '- Delivered verbal communication training\n- Led product marketing\n';
  const [written] = bulletDriftClaims(ul('Delivered verbal and written communication training'), src);
  check('"and written communication" warns instead of blocking', written?.blocking === false, written);
  const [thought] = bulletDriftClaims(ul('Delivered verbal communication training and thought leadership'), src);
  check('"and thought leadership" warns instead of blocking', thought?.blocking === false, thought);
  const [wrote] = bulletDriftClaims(ul('Delivered verbal communication training and wrote curriculum'), src);
  check('"and wrote curriculum" still blocks', wrote?.blocking === true, wrote);
}
// Review on #6630: the bullet's own verb must not score an anchor, or a source
// that shares only that verb ties in and vouches for it.
{
  const src = '- Used Kafka for event ingestion in the billing service\n- Led the migration of the auth service\n';
  const claims = bulletDriftClaims(ul('Led a Kafka migration for the billing service'), src);
  check('a source sharing only the verb does not vouch for it',
    claims.length === 1 && claims[0].added.includes('led')
      && claims[0].sourceLine.startsWith('Used Kafka'), claims);
  check('one shared non-verb word is still not an anchor',
    bulletDriftClaims(ul('Built it using a 3CX'), '- Ran it on 3CX.\n').length === 0, null);
}
// #6889: a soft-wrapped bullet or paragraph in cv.md is one statement on the
// source side, so a verbatim or reworded CV bullet does not read a continuation
// line's verb as drift. A new block (next list item, heading) still breaks.
{
  const wrappedBullet = '### Acme Corp\n\n'
    + '- Migrated the previous service desk tool for the operations team across the\n'
    + '  organization, established the CMDB through Discovery and its business services\n';
  const verbatim = ul('Migrated the previous service desk tool for the operations team across the organization, established the CMDB through Discovery and its business services');
  check('a verbatim copy of a wrapped source bullet does not flag "established"',
    bulletDriftClaims(verbatim, wrappedBullet).length === 0, bulletDriftClaims(verbatim, wrappedBullet));

  const wrappedParagraph = 'Joined the platform team as its sole engineer for the operations group the day the vendor\n'
    + 'contract was signed, built the initial foundation.\n';
  const paraCopy = ul('Joined the platform team as its sole engineer for the operations group the day the vendor contract was signed, built the initial foundation.');
  check('a verbatim copy of a wrapped source paragraph does not flag "built"',
    bulletDriftClaims(paraCopy, wrappedParagraph).length === 0, bulletDriftClaims(paraCopy, wrappedParagraph));

  // jwwoody's variant: a reworded bullet must not anchor to the continuation
  // line and flag its own opening verb, which the source bullet also uses.
  const wrappedReworded = '### Acme Corp\n**Software Engineer**\n\n'
    + '- Contributed across the wider backend service layer: signed-URL generation, livestream access\n'
    + '  rules and HLS asset endpoints in the media service.\n';
  const reworded = ul('Contributed endpoints for signed URLs, livestream access rules and video assets to our backend media services.');
  check('a reworded CV bullet does not flag the source bullet\'s own opening verb',
    !bulletDriftClaims(reworded, wrappedReworded).some(claim => claim.added.includes('contributed')),
    bulletDriftClaims(reworded, wrappedReworded));

  // Guard: a new list item after a wrapped bullet stays its own statement, so a
  // later bullet's verb cannot vouch for an unrelated CV bullet. If the wrap
  // swallowed the next item, "led" below would be vouched and the drift lost.
  const wrappedThenEntry = '- Supported the pricing team on the 2024\n'
    + '  repricing analysis end to end\n'
    + '- Led the migration of reporting to Snowflake\n';
  check('a new list item after a wrapped bullet stays its own statement',
    bulletDriftClaims(ul('Led the 2024 repricing analysis'), wrappedThenEntry).some(claim => claim.added.includes('led')),
    bulletDriftClaims(ul('Led the 2024 repricing analysis'), wrappedThenEntry));

  // Unicode bullet markers (LIST_MARKER_RE recognises • ‣ ◦ ⁃ ∙) also open a
  // block, so consecutive •-items are not merged and a later item's verb does
  // not vouch across the boundary.
  const unicodeBullets = '• Supported the pricing team on the 2024 repricing analysis\n'
    + '• Led the migration of reporting to Snowflake\n';
  check('a Unicode-bulleted list item stays its own statement',
    bulletDriftClaims(ul('Led the 2024 repricing analysis'), unicodeBullets).some(claim => claim.added.includes('led')),
    bulletDriftClaims(ul('Led the 2024 repricing analysis'), unicodeBullets));

  // A thematic break (---, ***, ___) is a block boundary, so statements on
  // either side are not merged and a verb below the rule does not vouch above.
  const thematicBreak = 'Presented the Q3 product roadmap\n'
    + '---\n'
    + 'Led the migration of reporting to Snowflake\n';
  check('a thematic break keeps the statements on either side separate',
    bulletDriftClaims(ul('Led the Q3 product roadmap'), thematicBreak).some(claim => claim.added.includes('led')),
    bulletDriftClaims(ul('Led the Q3 product roadmap'), thematicBreak));
}
// Review on #6630: an opening modifier from the JD is not a verb, so it warns.
{
  const [modifier] = drift(ul('Scalable ETL pipeline built in Python for finance reporting'));
  check('an opening non-verb modifier warns instead of blocking',
    modifier?.blocking === false && modifier.added.includes('scalable'), modifier);
  const [present] = drift(ul('Spearhead the 2024 repricing analysis'));
  check('a present-tense opening verb before a determiner still blocks',
    present?.blocking === true, present);
}
// Review on #6630: numbered "1)" markers, same-form participles, swap config.
check('reads "1)" numbered bullets',
  drift('## Experience\n1) Spearheaded the 2024 repricing analysis\n').length === 1, null);
{
  const src = '- Developed a data platform on AWS and Kafka\n';
  const [participle] = bulletDriftClaims(ul('Developed a data platform, built on AWS and Kafka'), src);
  check('"…, built on AWS" warns instead of blocking', participle?.blocking === false, participle);
  const [bare] = bulletDriftClaims(ul('Developed a data platform on AWS and built Kafka pipelines'), src);
  check('"and built Kafka pipelines" still blocks', bare?.blocking === true, bare);
  const [wrote] = bulletDriftClaims(ul('Developed a data platform on AWS and Kafka and wrote in Go'), src);
  check('"and wrote in Go" still blocks: its participle is "written"', wrote?.blocking === true, wrote);
}
check('a bullet with no source anchor is left to the other checks',
  drift(ul('Organised the company hackathon')).length === 0, null);

// Declared swaps are pairwise: valid only where the anchor has the left word.
check('allow_swaps clears a declared verb swap',
  drift(ul('Led a Kafka migration for the billing service'), { allowSwaps: ['used -> led'] }).length === 0, null);
check('allow_swaps folds inflections on both sides',
  drift(ul('Leading Kafka ingestion for the billing service'), { allowSwaps: ['uses -> led'] }).length === 0, null);
check('a multi-word swap needs every source-side word in the anchor',
  bulletDriftClaims(ul('Spearheaded Kafka pipelines for billing'), '- Reviewed Kafka pipelines for billing\n',
    { allowSwaps: ['used kafka -> spearheaded'] }).length === 1
    && bulletDriftClaims(ul('Spearheaded Kafka pipelines for billing'), '- Used Kafka pipelines for billing\n',
      { allowSwaps: ['used kafka -> spearheaded'] }).length === 0, null);
check('a swap does not apply to a bullet whose anchor lacks its source word',
  drift(ul('Led the 2024 repricing analysis'), { allowSwaps: ['used -> led'] }).length === 1, null);
check('a single-word allow_facts entry allows that verb',
  drift(ul('Spearheaded the 2024 repricing analysis'), { allowFacts: ['spearheaded'] }).length === 0, null);
check('"used" still matches "using" in its own anchor',
  drift(ul('Used Kafka for event ingestion in billing'), {}).length === 0
    && bulletDriftClaims(ul('Used Kafka for billing event ingestion'), '- Ingested billing events using Kafka\n').length === 0, null);
check('one shared tool name plus "using" is not an anchor',
  drift(ul('Grew pipeline using Kafka across three regions')).length === 0, null);
let threw = false;
try { drift(ul('Led a Kafka migration for the billing service'), { allowSwaps: ['led'] }); } catch { threw = true; }
check('a malformed allow_swaps entry fails closed', threw, null);

// LaTeX and markdown bullets are read the same way.
check('reads LaTeX \\resumeItem bullets',
  drift('\\begin{document}\\resumeItem{Led a Kafka migration for the billing service}\\end{document}').length === 1, null);
check('reads LaTeX \\item bullets',
  drift('\\begin{document}\\begin{itemize}\\item Rebuilt the payments service\n\\end{itemize}\\end{document}').length === 1, null);

// The skills block of templates/cv-template.tex is one unlabelled \item of
// "Category: items" rows. It lists skills and states no action, so it is not a
// bullet: its first row must not read as a verb ("opens a clause with 'static'").
const SKILLS_TEX = (rows) => '\\begin{document}\\section{Technical Skills}\n\\begin{itemize}\n[leftmargin=0.15in, label={}]\\small{\\item{\n'
  + rows.map(row => `        ${row} \\\\\n`).join('') + '}}\n\\end{itemize}\\end{document}';
const SKILLS_SOURCE = '# Jane Doe\n\n## Skills\n\n- Programming languages: Python, C\n- Security: Static analysis, fuzzing\n';
const skillsDrift = (rows) => bulletDriftClaims(SKILLS_TEX(rows), SKILLS_SOURCE);
check('does not read the LaTeX skills block as a bullet (rows in another order than cv.md)',
  skillsDrift(['\\textbf{Security}{: }{Static analysis, fuzzing}', '\\textbf{Programming languages}{: }{Python, C}']).length === 0,
  skillsDrift(['\\textbf{Security}{: }{Static analysis, fuzzing}', '\\textbf{Programming languages}{: }{Python, C}']));
check('reads it the same with a row that has no category',
  skillsDrift(['\\textbf{Security}{: }{Static analysis, fuzzing}', '{Python, C}']).length === 0, null);
check('still reads a real \\item bullet next to the skills block',
  drift(SKILLS_TEX(['\\textbf{Data}{: }{Kafka ingestion, billing service}'])
    .replace('\\end{document}', '\\begin{itemize}\\item Rebuilt the payments service\n\\end{itemize}\\end{document}')).length === 1, null);
check('a bullet that only starts with a bold label is still a bullet',
  drift('\\begin{document}\\begin{itemize}\\item \\textbf{Payments}{: }Rebuilt the payments service\n\\end{itemize}\\end{document}').length === 1, null);
check('reads it the same when no row has a category',
  skillsDrift(['{Python, Docker, Kubernetes}', '{Static analysis, fuzzing}']).length === 0,
  skillsDrift(['{Python, Docker, Kubernetes}', '{Static analysis, fuzzing}']));
check('reads it the same with the list options on the \\begin line',
  bulletDriftClaims(SKILLS_TEX(['\\textbf{Security}{: }{Static analysis, fuzzing}']).replace('\\begin{itemize}\n[', '\\begin{itemize}['),
    SKILLS_SOURCE).length === 0, null);
check('a bullet shaped like a skills row in a labelled list is still a bullet',
  drift('\\begin{document}\\begin{itemize}\\item{\n\\textbf{Payments}{: }{Rebuilt the payments service} \\\\\n}\n\\end{itemize}\\end{document}').length === 1, null);
check('a skills-shaped item after a closed unlabelled list is still a bullet',
  drift(SKILLS_TEX(['\\textbf{Data}{: }{Kafka ingestion, billing service}'])
    .replace('\\end{document}', '\\begin{itemize}\\item{\\textbf{Payments}{: }{Rebuilt the payments service} \\\\}\n\\end{itemize}\\end{document}')).length === 1, null);
check('reads markdown bullets',
  drift('## Experience\n- Spearheaded the 2024 repricing analysis\n').length === 1, null);
check('prose outside a list is not anchored',
  drift('<p>Led a Kafka migration for the billing service.</p>').length === 0, null);

// Through verifyFacts: blocking verdict, config, de-duplication, language skip.
const tmp = mkdtempSync(join(tmpdir(), 'career-ops-bullet-drift-'));
try {
  const source = join(tmp, 'cv.md');
  const config = join(tmp, 'cv-facts.json');
  const html = join(tmp, 'cv.html');
  writeFileSync(source, SOURCE);
  const write = (extra = {}) => writeFileSync(config, JSON.stringify({ allow_metrics: [], allow_facts: [], forbidden_phrases: [], ...extra }));
  write();
  const run = (target) => verifyFacts(target, { sourcePaths: [source], configPath: config });

  const blocked = run(ul('Led a Kafka migration for the billing service'));
  check('verifyFacts blocks a drifted bullet', blocked.verdict === 'block'
    && blocked.unsupportedFacts.some(claim => claim.kind === 'drift'), blocked);

  const ambiguous = run(ul('Built a Python ETL pipeline for finance and automated reporting'));
  check('verifyFacts reports an ambiguous drift as advisory, not a block',
    ambiguous.verdict === 'warn' && ambiguous.advisoryFacts.some(claim => claim.kind === 'drift')
      && !ambiguous.unsupportedFacts.some(claim => claim.kind === 'drift'), ambiguous);
  {
    const printed = [];
    printAdvisoryFacts(ambiguous.advisoryFacts.filter(claim => claim.kind === 'drift'), line => printed.push(line));
    const out = printed.join('\n');
    check('an advisory drift prints the verb, the source bullet and allow_swaps',
      /possible verb drift/.test(out) && /"automated"/.test(out) && /source: Built a Python ETL pipeline/.test(out)
        && /allow_swaps/.test(out) && !/unsourced drift/.test(out), out);
  }

  check('verifyFacts passes the source bullet verbatim',
    run(ul('Used Kafka for event ingestion in the billing service')).verdict === 'pass', null);

  // Source files are joined before the drift check reads them. A file with no
  // trailing newline must not soft-wrap into the next file's opening line, or a
  // verb from the second file would vouch for a bullet anchored in the first.
  // fileA deliberately has no trailing newline.
  {
    const fileA = join(tmp, 'a.md');
    const fileB = join(tmp, 'b.md');
    writeFileSync(fileA, '- Supported the pricing team on the 2024 repricing analysis');
    writeFileSync(fileB, 'Presented the migration of reporting to Snowflake\n');
    write();
    const across = verifyFacts(ul('Presented the 2024 repricing analysis'), { sourcePaths: [fileA, fileB], configPath: config });
    check('a verb in a second source file does not vouch across the file boundary',
      across.unsupportedFacts.some(claim => claim.kind === 'drift' && claim.added.includes('presented')), across);
  }

  write({ allow_swaps: ['used -> led'] });
  check('allow_swaps in cv-facts.json clears the block',
    run(ul('Led a Kafka migration for the billing service')).verdict === 'pass', null);

  write({ allow_facts: ['led a kafka migration for the billing service'] });
  check('allow_facts waives a drifted bullet by value',
    run(ul('Led a Kafka migration for the billing service')).verdict === 'pass', null);

  for (const entry of ['used -> led -> x', 'used ->', ' -> led']) {
    write({ allow_swaps: [entry] });
    let error = '';
    try { run(ul('Used Kafka for event ingestion in the billing service')); } catch (err) { error = err.message; }
    check(`allow_swaps entry ${JSON.stringify(entry)} is a config error naming the file`, error.includes(config), error);
  }
  write({ allow_swaps: 'used -> led' });
  let configThrew = false;
  try { run(ul('Rebuilt the payments service')); } catch { configThrew = true; }
  check('a non-array allow_swaps is a config error', configThrew, null);
  write();

  {
    const bullet = 'Owned the 2024 repricing analysis and wrote the pricing model';
    const scope = run(ul(bullet)).unsupportedFacts.find(claim => claim.kind === 'scope');
    write({ allow_facts: [scope?.value ?? ''] });
    const waived = run(ul(bullet));
    check('a waived scope finding does not hide a drift in the same bullet',
      Boolean(scope) && waived.verdict === 'block'
        && waived.unsupportedFacts.some(claim => claim.kind === 'drift' && claim.added.includes('wrote')), { scope, waived: waived.unsupportedFacts });
    write();
  }
  const owned = run(ul('Owned the 2024 repricing analysis end to end'));
  check('a bullet the scope check reports is not reported twice',
    owned.unsupportedFacts.filter(claim => claim.kind === 'scope').length === 1
      && !owned.unsupportedFacts.some(claim => claim.kind === 'drift'), owned.unsupportedFacts);

  writeFileSync(source, '- Utilizó Kafka para la ingesta de eventos en el servicio de facturación\n');
  const spanish = run(ul('Dirigió la migración de Kafka en el servicio de facturación'));
  check('a non-English document skips the drift check',
    !spanish.unsupportedFacts.some(claim => claim.kind === 'drift'), spanish.unsupportedFacts);
  writeFileSync(source, SOURCE);

  let message = '';
  try { assertFacts(ul('Rebuilt the payments service'), { sourcePaths: [source], configPath: config }); } catch (err) { message = err.message; }
  check('assertFacts names the added word, the source bullet and allow_swaps',
    /drift=rebuilt the payments service/.test(message) && /Reviewed pull requests/.test(message)
      && /allow_swaps/.test(message) && /"rebuilt"/.test(message)
      && /"reviewed -> rebuilt"/.test(message), message);
  check('the swap example names a labelled source bullet\'s verb, not its label',
    /"used -> led"/.test(driftClaimAdvice({ added: ['led'], sourceLine: 'Billing: Used Kafka for event ingestion' })), null);

  writeFileSync(html, ul('Spearheaded the 2024 repricing analysis'));
  const cli = spawnSync(NODE, [join(ROOT, 'verify-cv-facts.mjs'), html, '--source', source, '--config', config], { encoding: 'utf-8' });
  check('CLI exits 1 and prints the drift advice',
    cli.status === 1 && /drift: spearheaded the 2024 repricing analysis/.test(cli.stderr)
      && /source: Supported the pricing team/.test(cli.stderr) && /allow_swaps/.test(cli.stderr), cli.stderr);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
