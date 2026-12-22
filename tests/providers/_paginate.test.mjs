// providers/_paginate.mjs: a walk ends only on proof of the board's end.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

const { paginate: paginateRaw, reportWalks, SAFETY_CEILING_PAGES, rowFingerprint, parsePage } = await import(pathToFileURL(join(ROOT, 'providers/_paginate.mjs')).href);
const { withAbortScope, withConnectionScope, currentConnectionScope, currentAbortSignal } = await import(pathToFileURL(join(ROOT, 'providers/_connection-scope.mjs')).href);
const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);

const idOf = (j) => j.id;
// Most fakes here serve postings that ARE the source rows: give each page
// `rows: items` unless it states its own rows, and key progress on the row id.
const paginate = (ctx, entry, opts) => paginateRaw(ctx, entry, {
  rowId: idOf,
  ...opts,
  fetchPage: async (c, i) => { const p = await opts.fetchPage(c, i); return p && !('rows' in p) ? { ...p, rows: p.items } : p; },
});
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
  // 4. Progress is judged on the source rows, so dropped rows do not end the walk.
  {
    const w = await paginate({}, {}, {
      start: 0,
      fetchPage: async (o) => (o < 3 ? { items: o === 1 ? [] : [{ id: `k${o}` }], rows: [{ id: `r${o}` }], next: o + 1 } : { items: [], rows: [] }),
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
  // 8. Errors: a first-page error, a probe's error, and a failure with nothing
  // read are rethrown unchanged; any other later-page failure keeps what was read.
  {
    const down = new Error('down');
    let first = null;
    try { await paginate({}, {}, { start: 0, fetchPage: async () => { throw down; }, idOf }); } catch (e) { first = e; }
    const flaky = async (o) => { if (o === 50) throw new Error('blip'); return { items: [{ id: `f${o}` }], next: o + 1 }; };
    const w = await paginate({}, {}, { start: 0, fetchPage: flaky, idOf });
    let probeErr = null;
    const probeFail = Object.assign(new Error('budget'), { name: 'ProbePageBudgetReached' });
    try { await paginate({ maxPages: 5 }, {}, { start: 0, fetchPage: async (o) => { if (o === 1) throw probeFail; return { items: [{ id: `q${o}` }], next: o + 1 }; }, idOf }); } catch (e) { probeErr = e; }
    let nothing = null;
    const dropped = new Error('page 2 down');
    try { await paginate({}, {}, { start: 0, fetchPage: async (o) => { if (o === 1) throw dropped; return { items: [], rows: [{ id: 'r0' }], next: 1 }; }, idOf }); } catch (e) { nothing = e; }
    if (first === down && w.items.length === 50 && w.truncated?.reason === 'fetch-error' && w.error instanceof Error && probeErr === probeFail && nothing === dropped)
      pass('paginate: first-page, probe and nothing-to-keep failures rethrow unchanged; a later failure keeps what was read as a fetch-error partial');
    else fail(`paginate errors: first=${first?.message}, ${w.items.length}, ${JSON.stringify(w.truncated)}, probe=${probeErr?.message}, nothing=${nothing?.message}`);
    let removed = 0;
    for (const extra of [{ onError: 'partial' }, { ids: [] }]) {
      try { await paginateRaw({}, {}, { start: 0, fetchPage: async () => ({ items: [], rows: [] }), idOf, rowId: idOf, ...extra }); } catch (e) { if (e instanceof TypeError) removed++; }
    }
    try { await paginateRaw({}, {}, { start: 0, fetchPage: async () => ({ items: [], rows: [] }), idOf }); } catch (e) { if (e instanceof TypeError) removed++; }
    if (removed === 3) pass('paginate: onError/ids are refused and rowId is required, so no caller can opt out of raw-row progress or of keeping a partial read');
    else fail(`paginate removed options: ${removed}/3 refused`);
  }
  // 8b. A named refusal is reported under its own reason.
  {
    const windowed = async (o) => { if (o >= 100) throw Object.assign(new Error('window'), { walkReason: 'source-window' }); return { items: [{ id: `w${o}` }], next: o + 1 }; };
    const w = await paginate({}, {}, { start: 0, fetchPage: windowed, idOf });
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
    const w = await paginate({}, {}, { start: 0, fetchPage, idOf, parallel: { width: 6, step: (o) => o + 10 } });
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
    const w = await paginate({}, {}, { start: 0, idOf, fetchPage: async (o) => {
      if (o === 3) throw Object.assign(new Error('shell'), { walkReason: 'unrecognised-page', walkDetail: 'page 4 came back as an empty results shell' });
      return { items: [{ id: `u${o}` }], next: o + 1 };
    } });
    const jobs = reportWalks(w.items.slice(), 'fake', 'Named', [w.truncated]);
    console.error = prev;
    const line = lines.join('\n');
    if (jobs.truncated?.reason === 'unrecognised-page' && line.includes('empty results shell') && !line.includes('provider bug'))
      pass('reportWalks: a provider-named reason prints its own detail, not the ceiling text');
    else fail(`reportWalks named reason: ${JSON.stringify(jobs.truncated)} / ${line}`);
    const lines2 = []; console.error = (m) => lines2.push(String(m));
    reportWalks([{ id: 1 }], 'fake', 'Feed', [{ reason: 'source-window', fetched: 1, detail: 'the feed has no paging parameter' }]);
    console.error = prev;
    if (/no paging parameter/.test(lines2[0] ?? '') && !/split the entry/.test(lines2[0] ?? ''))
      pass('reportWalks: a provider detail wins over the generic advice for a known reason (no "split the entry" for a feed with no filters)');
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

  // 15. Id-less rows get a stable key: a repeated page of them stops the walk,
  // partial because no id proves they are the same postings; different id-less
  // rows are progress.
  {
    const calls = { n: 0 };
    const same = await paginate({}, {}, { start: 0, idOf, fetchPage: async (o) => { calls.n++; return { items: [{ title: 'a' }, { title: 'b' }], next: o + 1 }; } });
    const diff = await paginate({}, {}, { start: 0, idOf, fetchPage: async (o) => (o < 5 ? { items: [{ title: `t${o}` }], next: o + 1 } : { items: [], next: null }) });
    if (same.truncated?.reason === 'repeated-page' && calls.n === 2 && diff.end === 'empty' && diff.items.length === 5
      && rowFingerprint({ a: 1, b: 2 }) === rowFingerprint({ b: 2, a: 1 }) && rowFingerprint({ a: 1n }) !== rowFingerprint({ a: 2n }))
      pass('paginate: id-less rows are keyed by a stable fingerprint, so a repeated page stops the walk (partial) and new rows still count');
    else fail(`paginate fingerprint: same=${same.end}/${calls.n}, diff=${diff.end}/${diff.items.length}`);
  }
  // 16. A page without a row list is a failed page, never an empty board.
  {
    let first = null;
    try { await paginateRaw({}, {}, { start: 0, idOf, rowId: idOf, fetchPage: async () => ({ items: [], rows: undefined }) }); } catch (e) { first = e; }
    const w = await paginateRaw({}, {}, { start: 0, idOf, rowId: idOf, fetchPage: async (o) => (o < 3 ? { items: [{ id: `v${o}` }], rows: [{ id: `v${o}` }], next: o + 1 } : { items: [], rows: null, next: null }) });
    if (first?.walkReason === 'malformed-page' && w.items.length === 3 && w.truncated?.reason === 'malformed-page')
      pass('paginate: a page with no row list throws on page one and is a malformed-page partial later, never an empty board');
    else fail(`paginate malformed page: first=${first?.message}, ${w.items.length}, ${JSON.stringify(w.truncated)}`);
  }
  // 17. A transient transport failure is retried once at the helper, and not
  // again when the provider's own fetch*WithRetry already spent its retries.
  {
    let n = 0;
    const sleeps = [];
    const ctx = { sleep: async (ms) => { sleeps.push(ms); } };
    const w = await paginate(ctx, {}, { start: 0, idOf, fetchPage: async (o) => {
      if (o === 1 && n++ === 0) throw Object.assign(new Error('503'), { status: 503 });
      return o < 3 ? { items: [{ id: `y${o}` }], next: o + 1 } : { items: [], next: null };
    } });
    let m = 0;
    const w2 = await paginate(ctx, {}, { start: 0, idOf, fetchPage: async (o) => {
      if (o === 1) { m++; throw Object.assign(new Error('503 after retries'), { status: 503, attempts: 3 }); }
      return { items: [{ id: `z${o}` }], next: o + 1 };
    } });
    let p = 0;
    const w3 = await paginate(ctx, {}, { start: 0, idOf, fetchPage: async (o) => {
      if (o === 1) { p++; throw new TypeError('bad payload'); }
      return { items: [{ id: `x${o}` }], next: o + 1 };
    } });
    if (w.items.length === 3 && w.truncated === null && m === 1 && w2.truncated?.reason === 'fetch-error' && w2.error?.attempts === 3 && p === 1 && w3.truncated?.reason === 'fetch-error')
      pass('paginate: a 503 is retried once at the helper; a provider-retried error and a parse error are not retried again');
    else fail(`paginate retry: ${w.items.length}/${JSON.stringify(w.truncated)}, provider-retried calls=${m}, parse calls=${p}`);
  }
  // 18. Pacing: every page after the first waits opts.delayMs, else ctx.pageDelayMs.
  {
    const sleeps = [];
    const ctx = { pageDelayMs: 250, sleep: async (ms) => { sleeps.push(ms); } };
    await paginate(ctx, {}, { start: 0, idOf, fetchPage: board(30, 10, { reportTotal: false }) });
    const own = [];
    await paginate({ pageDelayMs: 250, sleep: async (ms) => { own.push(ms); } }, {}, { start: 0, idOf, delayMs: 1000, fetchPage: board(30, 10, { reportTotal: false }) });
    const none = [];
    await paginate({ sleep: async (ms) => { none.push(ms); } }, {}, { start: 0, idOf, fetchPage: board(30, 10, { reportTotal: false }) });
    if (JSON.stringify(sleeps) === '[250,250,250]' && JSON.stringify(own) === '[1000,1000,1000]' && none.length === 0)
      pass('paginate paces each page after the first: the provider\'s delayMs, else the transport\'s pageDelayMs; an unpaced test ctx waits nothing');
    else fail(`paginate pacing: ${JSON.stringify(sleeps)} ${JSON.stringify(own)} ${JSON.stringify(none)}`);
  }
  // 19. The board's watchdog deadline: stop with what was read, reported partial.
  {
    const ac = new AbortController();
    const w = await withAbortScope(ac.signal, () => paginate({}, {}, { start: 0, idOf, fetchPage: async (o) => {
      await new Promise((r) => setTimeout(r, 20));
      return { items: [{ id: `dl${o}` }], next: o + 1 };
    } }), { deadlineAt: Date.now() + 300 });
    if (w.truncated?.reason === 'deadline' && w.items.length > 0 && w.items.length < 15)
      pass(`paginate: near the board's watchdog deadline the walk stops and returns ${w.items.length} postings as a deadline partial`);
    else fail(`paginate deadline: ${w.items.length}, ${JSON.stringify(w.truncated)}`);
  }
  // 20. Prefetched pages are settled before the walk returns.
  {
    let pending = 0;
    const fetchPage = async (o) => {
      pending++;
      await new Promise((r) => setTimeout(r, o === 0 ? 0 : 15));
      pending--;
      return { items: o === 10 ? [{ id: 'short' }] : Array.from({ length: 10 }, (_, i) => ({ id: `pf${o + i}` })), next: o === 10 ? null : o + 10, total: 100 };
    };
    const w = await paginate({}, {}, { start: 0, idOf, fetchPage, parallel: { width: 6, step: (o) => o + 10 } });
    if (w.end === 'last-page' && pending === 0) pass('paginate: prefetched pages still in flight are settled before the walk returns');
    else fail(`paginate drain: end=${w.end}, pending=${pending}`);
  }
  // 21. A repeated page short of the reported total is partial; past it, complete.
  {
    const rep = await paginate({}, {}, { start: 0, idOf, fetchPage: async (o) => ({ items: [{ id: `r${Math.min(o, 4)}` }], next: o + 1, total: 50 }) });
    const ok = await paginate({}, {}, { start: 0, idOf, fetchPage: async (o) => ({ items: [{ id: `r${Math.min(o, 4)}` }], next: o + 1, total: 5 }) });
    if (rep.truncated?.reason === 'repeated-page' && rep.items.length === 5 && ok.truncated === null && ok.end === 'no-new-ids')
      pass('paginate: a re-served page while the source reports more is a repeated-page partial; at the total it is the board\'s end');
    else fail(`paginate repeated page: ${JSON.stringify(rep.truncated)} / ${ok.end}`);
  }
  // 22. max_jobs holds on every way out of the walk, a failed page with siblings in flight included.
  {
    const fetchPage = async (o) => {
      if (o === 2) throw new Error('page 2 failed');
      return { items: [{ id: `s${o}` }, { id: `s${o + 1}` }], next: o + 2, total: 20 };
    };
    const w = await paginate({}, { max_jobs: 3 }, { start: 0, idOf, fetchPage, parallel: { width: 4, step: (o) => o + 2 } });
    if (w.items.length === 3 && w.truncated?.reason === 'fetch-error' && w.truncated.fetched === 3) pass('paginate: max_jobs also bounds the postings kept from pages in flight when one fails');
    else fail(`paginate sibling max_jobs: ${w.items.length}, ${JSON.stringify(w.truncated)}`);
  }
  // 23. A walk that ends cancels its prefetched pages through the scope's signal, and only those.
  {
    const parent = new AbortController();
    const seen = [];
    let agent;
    const w = await withConnectionScope(() => { agent = currentConnectionScope()?.agent; return paginate({}, {}, { start: 0, idOf, fetchPage: (o) => {
      if (o === 0) return Promise.resolve({ items: Array.from({ length: 10 }, (_, i) => ({ id: `c${i}` })), next: 10, total: 100 });
      if (o === 10) return Promise.resolve({ items: [{ id: 'c10' }], next: null });
      const signal = currentAbortSignal();
      seen.push({ signal, agent: currentConnectionScope()?.agent });
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    }, parallel: { width: 4, step: (o) => o + 10 } }); }, { signal: parent.signal });
    if (w.end === 'last-page' && w.items.length === 11 && seen.length === 3 && seen.every((s) => s.signal.aborted && s.agent === agent) && !parent.signal.aborted)
      pass('paginate: a finished walk cancels the pages it prefetched, in the board\'s own pool, without aborting the board');
    else fail(`paginate prefetch cancel: ${w.end}, ${w.items.length}, ${seen.map((s) => s.signal?.aborted)}`);
  }
  // 24. A prefetched page that ignores the cancel cannot hold the walk past the board's deadline.
  {
    const ac = new AbortController();
    const deadlineAt = Date.now() + 400;
    const timers = [];
    const w = await withAbortScope(ac.signal, () => paginate({}, {}, { start: 0, idOf, fetchPage: async (o) => {
      if (o === 0) return { items: Array.from({ length: 10 }, (_, i) => ({ id: `h${i}` })), next: 10, total: 100 };
      if (o === 10) return { items: [{ id: 'h10' }], next: null };
      return new Promise((resolve) => { timers.push(setTimeout(() => resolve({ items: [], next: null }), 3000)); });
    }, parallel: { width: 4, step: (o) => o + 10 } }), { deadlineAt });
    const inTime = Date.now() < deadlineAt;
    timers.forEach(clearTimeout);
    if (inTime && w.items.length === 11) pass('paginate: a prefetched page that never settles does not hold the walk past the board\'s deadline');
    else fail(`paginate hung prefetch: inTime=${inTime}, ${w.items.length}`);
  }
  // 25. An empty page that leads on is a counted request: limits and the ceiling hold, and the feed is still followed.
  {
    const feed = (/** @type {{ n: number }} */ calls) => async (o) => { calls.n++; return o < 3 ? { items: [], next: o + 1, continues: true } : { items: [{ id: 'far' }], next: null }; };
    const a = { n: 0 }; const b = { n: 0 }; const c = { n: 0 };
    const whole = await paginate({}, {}, { start: 0, idOf, fetchPage: feed(a) });
    const sample = await paginate({}, { max_pages: 1 }, { start: 0, idOf, fetchPage: feed(b) });
    const endless = await paginate({}, {}, { start: 0, idOf, ceiling: 5, fetchPage: async (o) => { c.n++; return { items: [], next: o + 1, continues: true }; } });
    if (whole.items.length === 1 && whole.pages === 4 && whole.truncated === null && b.n === 1 && sample.truncated?.reason === 'entry-limit' && c.n === 5 && endless.truncated?.reason === 'safety-ceiling')
      pass('paginate: an empty page that leads on is followed, and each one counts toward max_pages and the ceiling');
    else fail(`paginate continues: ${whole.items.length}/${whole.pages}, ${b.n} ${JSON.stringify(sample.truncated)}, ${c.n} ${JSON.stringify(endless.truncated)}`);
  }
  // 26. parsePage(): a page the provider's parser refuses is named for what it is.
  {
    const w = await paginate({}, {}, { start: 0, idOf, fetchPage: async (o) => (o === 0 ? { items: [{ id: 'm0' }], next: 1 } : parsePage(() => { throw new Error('markup changed'); })) });
    if (w.items.length === 1 && w.truncated?.reason === 'malformed-page' && w.truncated.detail === 'markup changed') pass('paginate: a later page parsePage() could not read keeps the walk and is reported malformed-page');
    else fail(`paginate parsePage: ${JSON.stringify(w.truncated)}`);
  }
} finally {
  console.error = origErr;
}
