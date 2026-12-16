// Guard: no provider ends pagination on a fixed count.
//
// A page or job cap (MAX_PAGES, MAX_JOBS, a `max_pages` default) silently cut
// every board bigger than the constant: SuccessFactors stopped Celestica at 40
// pages while it was still returning new postings. providers/_paginate.mjs is
// the one loop that ends a walk on proof of the board's end; a provider that
// paginates must use it.
//
// This test fails when a provider outside NOT_YET_MIGRATED mentions a cap
// identifier, so a new provider cannot add one. It also fails when a provider
// on the list no longer does, so the list only shrinks: migrate a provider,
// then delete its line.
//
// What it does not catch: a cap under another name (`for (let i = 0; i < 40;
// i++)`, `LIMIT`, `while (offset < 5000)`), or a migrated provider that ends
// a walk on its own count inside fetchPage. tests/providers/_paginate.test.mjs
// pins the helper's end rules; each migrated provider's own test pins a fake
// board bigger than its old cap.
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';

const CAP_RE = /\b(?:[A-Z_]*MAX_(?:PAGES|JOBS|RESULTS|POSTINGS|OFFSET|ITEMS|ROWS)[A-Z_]*|max_?pages|max_?jobs|maxPages|maxJobs)\b/;

// Providers that still end pagination on a count (tracked follow-up: migrate
// each to providers/_paginate.mjs, with a fake board bigger than its old cap).
const NOT_YET_MIGRATED = new Set([
  '4dayweek.mjs', 'a16z-speedrun-talent.mjs', 'adp-myjobs.mjs', 'adp-workforcenow.mjs',
  'aldi-nord.mjs', 'alibaba.mjs', 'amazon.mjs', 'apple.mjs',
  'applicantstack.mjs', 'arbeitnow.mjs', 'avature.mjs', 'beesite.mjs',
  'bite.mjs', 'bizneo.mjs', 'builtin.mjs', 'bulldogjob.mjs', 'candidateportal.mjs',
  'careerplug.mjs', 'careerviet.mjs', 'clearcompany.mjs', 'computrabajo.mjs', 'concludis.mjs',
  'consider.mjs', 'csod.mjs', 'darwinbox.mjs', 'dassault.mjs', 'deutschebahn.mjs', 'dover.mjs',
  'eightfold.mjs', 'empfehlungsbund.mjs', 'epam.mjs', 'feishu-jobs.mjs',
  'flowxtra.mjs', 'getonbrd.mjs', 'getro.mjs', 'glints.mjs', 'goldman.mjs', 'google.mjs',
  'gupy.mjs', 'harri.mjs', 'hecklerkoch.mjs', 'higherme.mjs', 'himalayas.mjs',
  'hirehive.mjs', 'ibm.mjs', 'icims.mjs', 'inrecruiting.mjs', 'instahyre.mjs',
  'internshala.mjs', 'itviec.mjs', 'jazzhr.mjs', 'jibeapply.mjs', 'jobbankca.mjs', 'jobicy.mjs',
  'jobindex.mjs', 'jobscz.mjs', 'jobstreet.mjs', 'join.mjs', 'justjoin.mjs', 'kalibrr.mjs',
  'kariyer.mjs', 'landingjobs.mjs', 'lever.mjs', 'magneto.mjs', 'manatal.mjs',
  'meituan.mjs', 'mokahr.mjs', 'mycareersfuture.mjs', 'neogov.mjs', 'netempregos.mjs',
  'nofluffjobs.mjs', 'occ.mjs', 'odoo.mjs', 'onlyfy.mjs', 'oraclecloud.mjs', 'pageup.mjs',
  'peoplesoft.mjs', 'phenom.mjs', 'platsbanken.mjs', 'polymer.mjs', 'pracecz.mjs',
  'prospective.mjs', 'radancy.mjs', 'recman.mjs', 'remotli.mjs', 'rexx.mjs', 'rheinmetall.mjs',
  'ripplehire.mjs', 'rippling.mjs', 'schoolspring.mjs', 'senjob.mjs',
  'smartrecruiters.mjs', 'softgarden.mjs', 'solidjobs.mjs', 'successfactors-classic.mjs',
  'talentlink.mjs', 'talents-connect.mjs', 'taleo.mjs', 'taleobe.mjs', 'teamtailor.mjs',
  'techinasia.mjs', 'telegram-channel.mjs', 'tencent.mjs', 'tes.mjs', 'thehub.mjs', 'tiktok.mjs',
  'tkms.mjs', 'traffit.mjs', 'trakstar.mjs', 'ultipro.mjs', 'umantis.mjs', 'vdab.mjs',
  'velorahr.mjs', 'wellfound.mjs', 'workday.mjs', 'workstream.mjs', 'wp-job-manager.mjs',
  'yobber.mjs', 'yourator.mjs',
]);

const dir = join(ROOT, 'providers');
const offenders = [];
const stale = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== '_paginate.mjs').sort()) {
  const code = readFileSync(join(dir, file), 'utf8').split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l));
  // ctx.maxPages is the health-probe hint (verify-portals asks for one page),
  // not a cap; the helper reads it, and a provider may check it to skip extras.
  const hit = code.find((l) => CAP_RE.test(l.replace(/\bctx\??\.maxPages\b/g, '')));
  if (hit && !NOT_YET_MIGRATED.has(file)) offenders.push(`${file}: ${hit.trim()}`);
  if (!hit && NOT_YET_MIGRATED.has(file)) stale.push(file);
}
const missing = [...NOT_YET_MIGRATED].filter((f) => !readdirSync(dir).includes(f));

if (offenders.length === 0) pass('no provider outside the not-yet-migrated list ends pagination on a count (MAX_PAGES / MAX_JOBS / max_pages)');
else fail(`providers end pagination on a count; walk with providers/_paginate.mjs instead:\n    ${offenders.join('\n    ')}`);
if (stale.length === 0 && missing.length === 0) pass(`not-yet-migrated list is exact (${NOT_YET_MIGRATED.size} providers left)`);
else fail(`remove from NOT_YET_MIGRATED (migrated or deleted): ${[...stale, ...missing].join(', ')}`);
