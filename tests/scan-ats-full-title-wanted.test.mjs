// The reverse sweep hands a provider that pays extra per posting (Workday's
// detail GETs) the same title decision processJobs() applies afterwards, so no
// request goes to a title the sweep then drops.
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\nscan-ats-full — title decision for the provider');

const { entryFetchCtx } = await import(pathToFileURL(join(ROOT, 'scan-ats-full.mjs')).href);
const check = (ok, msg) => (ok ? pass(msg) : fail(msg));

const seen = [];
const titleFilter = (title, slug) => { seen.push(slug); return /solidity/i.test(title); };
const sourceCtx = { sinceMs: 5, idCache: 'cache' };
const ctx = entryFetchCtx(sourceCtx, { name: 'acme' }, titleFilter);

check(ctx.titleWanted('Solidity Engineer') === true, 'a wanted title is passed through');
check(ctx.titleWanted('Account Executive') === false, 'a dropped title is refused');
check(seen.every((s) => s === 'acme'), 'the company slug reaches the title filter (title_filter_overrides are per company)');
check(ctx.sinceMs === 5 && ctx.idCache === 'cache', 'the rest of the source context is kept');
check(!('titleWanted' in sourceCtx), 'the shared source context is not mutated');
