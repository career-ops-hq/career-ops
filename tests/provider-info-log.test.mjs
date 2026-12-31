// tests/provider-info-log.test.mjs — a provider's informational lines go
// through ctx.info when the caller supplies one, so scan-ats-full.mjs can keep
// thousands of per-board notes out of a sweep's log unless --verbose (#8848).
import { join } from 'path';
import { pathToFileURL } from 'url';
import { readFileSync } from 'fs';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\nproviderInfo — informational provider lines');

const { providerInfo } = await import(pathToFileURL(join(ROOT, 'providers/_http.mjs')).href);

{
  const seen = [];
  providerInfo({ info: (m) => seen.push(m) }, 'ℹ️  note');
  if (seen.length === 1 && seen[0] === 'ℹ️  note') pass('a ctx.info function receives the line');
  else fail(`ctx.info: ${JSON.stringify(seen)}`);
}

{
  const original = console.error;
  const seen = [];
  console.error = (m) => seen.push(m);
  try {
    providerInfo({}, 'ℹ️  a');
    providerInfo(undefined, 'ℹ️  b');
  } finally {
    console.error = original;
  }
  if (seen.join(',') === 'ℹ️  a,ℹ️  b') pass('without ctx.info the line goes to stderr as before');
  else fail(`stderr fallback: ${JSON.stringify(seen)}`);
}

// No provider prints an informational line around ctx.info.
{
  const offenders = ['workday', 'greenhouse', 'ashby'].filter((name) =>
    /console\.(error|log|warn)\(`ℹ️/.test(readFileSync(join(ROOT, 'providers', `${name}.mjs`), 'utf8')));
  if (offenders.length === 0) pass('workday, greenhouse and ashby send ℹ️ lines through providerInfo');
  else fail(`still printing ℹ️ directly: ${offenders.join(', ')}`);
}

// scan-ats-full silences them unless --verbose.
{
  const src = readFileSync(join(ROOT, 'scan-ats-full.mjs'), 'utf8');
  if (/info: opts\.verbose \? \(message\) => console\.error\(message\) : \(\) => \{\}/.test(src)) pass('scan-ats-full.mjs passes an info sink that prints only under --verbose');
  else fail('scan-ats-full.mjs does not gate ctx.info on --verbose');
}
