// providers/_paginate.mjs: a walk ends only on proof of the board's end.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

const { paginate, reportWalks, SAFETY_CEILING_PAGES } = await import(pathToFileURL(join(ROOT, 'providers/_paginate.mjs')).href);
const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);

const idOf = (j) => j.id;
// A fake offset board: `total` postings, `size` per page.
function board(total, size, { reportTotal = true, calls = { n: 0 } } = {}) {
  return async (offset) => {
    calls.n++;
    const n = Math.max(0, Math.min(size, total - offset));
    const items = Array.from({ length: n }, (_, i) => ({ id: `p${offset + i}` }));
    return { items, next: n < size ? null : offset + n, ...(reportTotal ? { total } : {}) };
  };
}

const warns = [];
const origErr = console.error;
console.error = (...a) => warns.push(a.join(' '));
try {
  // 1. A board far bigger than any old cap (largest default was ~5,000) is read whole.
  {
    const calls = { n: 0 };
    const w = await paginate({}, {}, { start: 0, fetchPage: board(12_345, 25, { calls }), idOf });
    if (w.items.length === 12_345 && new Set(w.items.map(idOf)).size === 12_345 && w.truncated === null && w.end === 'last-page' && calls.n === 494) pass('paginate reads a 12,345-posting board whole over 494 pages and ends on the short last page');
    else fail(`paginate big board: ${w.items.length} items, end=${w.end}, calls=${calls.n}`);
  }
  {
    const w = await paginate({}, {}, { start: 0, fetchPage: board(5000, 20, { reportTotal: false }), idOf });
    if (w.items.length === 5000 && w.end === 'empty' && w.truncated === null) pass('paginate without a total: an exact-multiple board ends on the empty page');
    else fail(`paginate no-total: ${w.items.length}, end=${w.end}`);
    const w2 = await paginate({}, {}, { start: 0, fetchPage: board(5003, 20, { reportTotal: false }), idOf });
    if (w2.items.length === 5003 && w2.end === 'last-page') pass('paginate without a total: a short last page ends the walk');
    else fail(`paginate short page: ${w2.items.length}, end=${w2.end}`);
  }
  // 2. Cursor (token) paging.
  {
    const w = await paginate({}, {}, {
      start: '',
      fetchPage: async (tok) => { const n = tok ? Number(tok) : 0; return { items: [{ id: `t${n}` }], next: n < 2999 ? String(n + 1) : null }; },
      idOf,
    });
    if (w.items.length === 3000 && w.end === 'last-page') pass('paginate follows a next-page token until the source gives none');
    else fail(`paginate token: ${w.items.length}, end=${w.end}`);
  }
  // 3. A server that ignores the offset (or wraps) ends on a page of seen ids, not a cap.
  {
    const calls = { n: 0 };
    const w = await paginate({}, {}, { start: 0, fetchPage: async (o) => { calls.n++; return { items: [{ id: `x${o % 100}` }], next: o + 1 }; }, idOf });
    if (w.items.length === 100 && w.end === 'no-new-ids' && calls.n === 101 && w.truncated === null) pass('paginate stops on a page holding only already-seen ids');
    else fail(`paginate wrap: ${w.items.length}, end=${w.end}, calls=${calls.n}`);
  }
  // 4. `ids` judges progress on source rows, so dropped rows do not end the walk.
  {
    const w = await paginate({}, {}, {
      start: 0,
      fetchPage: async (o) => (o < 3 ? { items: o === 1 ? [] : [{ id: `k${o}` }], ids: [`r${o}`], next: o + 1 } : { items: [], ids: [] }),
      idOf,
    });
    if (w.items.length === 2 && w.end === 'empty' && w.pages === 4) pass('paginate counts source ids, so a page whose rows were all dropped does not end the walk');
    else fail(`paginate ids: ${w.items.length}, end=${w.end}, pages=${w.pages}`);
  }
  // 5. The safety ceiling is a reported failure, never a quiet partial.
  {
    warns.length = 0;
    const endless = async (o) => ({ items: [{ id: `e${o}` }], next: o + 1 });
    const w = await paginate({}, {}, { start: 0, fetchPage: endless, idOf, ceiling: 50 });
    const jobs = reportWalks(w.items.slice(), 'fake', 'Endless', [w.truncated]);
    const t = boardTruncation(jobs);
    if (w.items.length === 50 && w.truncated?.reason === 'safety-ceiling' && t?.reason === 'safety-ceiling' && warns.length === 1 && /Endless partly read \(safety-ceiling/.test(warns[0]) && /not a cap to raise/.test(warns[0])) pass('paginate: hitting the safety ceiling marks the board partly read (scan "partly read" block, portal-health partial)');
    else fail(`paginate ceiling: ${w.items.length}, t=${JSON.stringify(t)}, warns=${JSON.stringify(warns)}`);
    if (SAFETY_CEILING_PAGES >= 10_000) pass(`paginate safety ceiling is ${SAFETY_CEILING_PAGES} requests, far past any real board`);
    else fail(`paginate safety ceiling lowered to ${SAFETY_CEILING_PAGES}: it is a loop guard, not a cap`);
  }
  // 6. A health probe (ctx.maxPages) is the only silent bound.
  {
    const w = await paginate({ maxPages: 1 }, {}, { start: 0, fetchPage: board(5000, 25), idOf });
    if (w.items.length === 25 && w.truncated === null && w.end === 'probe') pass('paginate: a health probe reads ctx.maxPages pages, unreported');
    else fail(`paginate probe: ${w.items.length}, ${JSON.stringify(w.truncated)}`);
  }
  // 6b. A probe never reports an entry limit, even one below ctx.maxPages.
  {
    const w = await paginate({ maxPages: 3 }, { max_pages: 2 }, { start: 0, fetchPage: board(5000, 25), idOf });
    if (w.items.length === 50 && w.truncated === null) pass('paginate: under a probe an entry max_pages below ctx.maxPages is silent');
    else fail(`paginate probe+limit: ${w.items.length}, ${JSON.stringify(w.truncated)}`);
  }
  // 7. max_pages / max_jobs on the entry are a deliberate sample, reported as partial.
  {
    const w = await paginate({}, { max_pages: 4 }, { start: 0, fetchPage: board(5000, 25), idOf });
    const w2 = await paginate({}, { max_jobs: 60 }, { start: 0, fetchPage: board(5000, 25), idOf });
    const w3 = await paginate({}, { max_pages: 400 }, { start: 0, fetchPage: board(500, 25), idOf });
    if (w.items.length === 100 && w.truncated?.reason === 'entry-limit' && w.truncated.total === 5000
      && w2.items.length === 60 && w2.truncated?.reason === 'entry-limit'
      && w3.items.length === 500 && w3.truncated === null) pass('paginate: entry max_pages/max_jobs is honoured and reported as entry-limit; a board within it is whole');
    else fail(`paginate entry limit: ${w.items.length}/${JSON.stringify(w.truncated)} ${w2.items.length}/${JSON.stringify(w2.truncated)} ${w3.items.length}`);
  }
  // 8. Errors: first page throws; later pages throw or report partial per onError.
  {
    let threw = 0;
    try { await paginate({}, {}, { start: 0, fetchPage: async () => { throw new Error('down'); }, idOf, onError: 'partial' }); } catch { threw++; }
    const flaky = async (o) => { if (o === 50) throw new Error('blip'); return { items: [{ id: `f${o}` }], next: o + 1 }; };
    try { await paginate({}, {}, { start: 0, fetchPage: flaky, idOf }); } catch { threw++; }
    const w = await paginate({}, {}, { start: 0, fetchPage: flaky, idOf, onError: 'partial' });
    if (threw === 2 && w.items.length === 50 && w.truncated?.reason === 'fetch-error' && w.error instanceof Error) pass('paginate: a first-page error throws; a later one throws by default or is a reported partial with onError:"partial"');
    else fail(`paginate errors: threw=${threw}, ${w.items.length}, ${JSON.stringify(w.truncated)}`);
  }
  // 8b. A named refusal is reported under its own reason.
  {
    const windowed = async (o) => { if (o >= 100) throw Object.assign(new Error('window'), { walkReason: 'source-window' }); return { items: [{ id: `w${o}` }], next: o + 1 }; };
    const w = await paginate({}, {}, { start: 0, fetchPage: windowed, idOf, onError: 'partial' });
    if (w.items.length === 100 && w.truncated?.reason === 'source-window') pass('paginate: an error carrying walkReason is reported under that reason (source-window)');
    else fail(`paginate walkReason: ${w.items.length}, ${JSON.stringify(w.truncated)}`);
  }
  // 9. Parallel prefetch: in order, whole, and never past the reported total.
  {
    const calls = { n: 0 };
    let inFlight = 0, peak = 0;
    const base = board(1234, 10, { calls });
    const fetchPage = async (o) => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 1)); inFlight--; return base(o); };
    const w = await paginate({}, {}, { start: 0, fetchPage, idOf, parallel: { width: 6, step: (o) => o + 10 } });
    const ordered = w.items.every((it, i) => it.id === `p${i}`);
    if (w.items.length === 1234 && ordered && calls.n === 124 && peak === 6 && w.end === 'last-page') pass('paginate parallel: 6 in flight, in order, exactly the 124 pages the total needs');
    else fail(`paginate parallel: ${w.items.length}, ordered=${ordered}, calls=${calls.n}, peak=${peak}, end=${w.end}`);
  }
  // 9a. A failed page in parallel mode keeps its already-fetched siblings, and is still partial.
  {
    const fetchPage = async (o) => { if (o === 10) throw new Error('503'); return { items: Array.from({ length: 10 }, (_, i) => ({ id: `s${o + i}` })), next: o + 10, total: 30 }; };
    const w = await paginate({}, {}, { start: 0, fetchPage, idOf, onError: 'partial', parallel: { width: 6, step: (o) => o + 10 } });
    if (w.items.length === 20 && w.truncated?.reason === 'fetch-error') pass('paginate parallel: a failed page keeps its fetched siblings and reports fetch-error');
    else fail(`paginate sibling: ${w.items.length}, ${JSON.stringify(w.truncated)}`);
  }
  // 9b. An understated (clamped) total is not an end: the walk goes on while the board serves postings.
  {
    const calls = { n: 0 };
    const real = board(3000, 10, { calls });
    const w = await paginate({}, {}, { start: 0, fetchPage: async (o) => ({ ...(await real(o)), total: 1000 }), idOf, parallel: { width: 6, step: (o) => o + 10 } });
    if (w.items.length === 3000 && w.truncated === null && calls.n === 301) pass('paginate: a clamped total (1,000 of 3,000) does not end the walk');
    else fail(`paginate clamped total: ${w.items.length}, calls=${calls.n}, end=${w.end}`);
  }
  // 10. A documented early end (e.g. --since) is the board's end for this walk, not a partial.
  {
    const w = await paginate({}, {}, { start: 0, fetchPage: async (o) => ({ items: [{ id: `d${o}` }], next: o + 1, ...(o === 9 ? { end: 'since-bound' } : {}) }), idOf });
    if (w.items.length === 10 && w.end === 'since-bound' && w.truncated === null) pass('paginate: a provider-proved early end (since-bound) ends the walk unreported');
    else fail(`paginate early end: ${w.items.length}, end=${w.end}`);
  }
  // 11. A provider-named reason prints its own detail, never the safety-ceiling text.
  {
    const lines = [];
    const prev = console.error; console.error = (m) => lines.push(String(m));
    const w = await paginate({}, {}, { start: 0, onError: 'partial', idOf, fetchPage: async (o) => {
      if (o === 3) throw Object.assign(new Error('shell'), { walkReason: 'unrecognised-page', walkDetail: 'page 4 came back as an empty results shell' });
      return { items: [{ id: `u${o}` }], next: o + 1 };
    } });
    const jobs = reportWalks(w.items.slice(), 'fake', 'Named', [w.truncated]);
    console.error = prev;
    const line = lines.join('\n');
    if (jobs.truncated?.reason === 'unrecognised-page' && line.includes('empty results shell') && !line.includes('provider bug'))
      pass('reportWalks: a provider-named reason prints its own detail, not the ceiling text');
    else fail(`reportWalks named reason: ${JSON.stringify(jobs.truncated)} / ${line}`);
  }
  // 12. An entry max_jobs sample holds on the final page too.
  {
    const w = await paginate({}, { max_jobs: 10 }, { start: 0, fetchPage: async () => ({ items: Array.from({ length: 25 }, (_, i) => ({ id: `f${i}` })), next: null }), idOf });
    const exact = await paginate({}, { max_jobs: 25 }, { start: 0, fetchPage: async () => ({ items: Array.from({ length: 25 }, (_, i) => ({ id: `e${i}` })), next: null }), idOf });
    if (w.items.length === 10 && w.truncated?.reason === 'entry-limit' && w.truncated.fetched === 10
      && exact.items.length === 25 && exact.truncated === null && exact.end === 'last-page')
      pass('paginate: max_jobs trims a final page that crosses it (reported), and a board ending exactly at it is complete');
    else fail(`paginate max_jobs on final page: ${w.items.length} ${JSON.stringify(w.truncated)} / exact ${exact.items.length} ${exact.end}`);
  }
  // 13. reportWalks: a failure outranks a sample, and a total survives only a single walk.
  {
    const prev = console.error; const lines = []; console.error = (m) => lines.push(String(m));
    const mixed = reportWalks([{ id: 1 }, { id: 2 }, { id: 3 }], 'fake', 'Mixed', [
      { reason: 'entry-limit', fetched: 2, total: 900 }, null, { reason: 'fetch-error', fetched: 1, total: 40 },
    ]);
    const single = reportWalks([{ id: 1 }, { id: 2 }], 'fake', 'Single', [{ reason: 'entry-limit', fetched: 2, total: 900 }]);
    console.error = prev;
    if (mixed.truncated?.reason === 'fetch-error' && mixed.truncated.total === undefined && mixed.truncated.fetched === 3
      && /partly read \(fetch-error, 3 read\)/.test(lines[0] ?? '')
      && single.truncated?.reason === 'entry-limit' && single.truncated.total === 900 && /2 of 900/.test(lines[1] ?? ''))
      pass('reportWalks: a fetch-error outranks an entry-limit sample; a walk total is kept only for a single walk, with the same count in the line and the mark');
    else fail(`reportWalks severity/scope: ${JSON.stringify(mixed.truncated)} ${JSON.stringify(single.truncated)} / ${lines.join(' | ')}`);
  }
  // 14. A malformed id never throws the walk, never fakes a repeated page, and its row is kept.
  {
    const bad = { toString: null };
    const w = await paginate({}, {}, { start: 0, idOf, fetchPage: async (o) => (o < 2
      ? { items: [{ id: bad }, { id: `m${o}` }], next: o + 1 }
      : { items: [], next: null }) });
    if (w.items.length === 4 && w.end === 'empty' && w.truncated === null) pass('paginate: a row with a malformed id is kept and never ends or throws the walk');
    else fail(`paginate malformed id: ${w.items.length}, end=${w.end}`);
  }
} finally {
  console.error = origErr;
}
