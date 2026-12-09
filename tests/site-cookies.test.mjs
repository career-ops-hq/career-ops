// tests/site-cookies.test.mjs — lib/site-cookies.mjs, the fixed cookie a board's
// own script sets before it serves any page (Net-Empregos: `nechk=1`).
//
// Without it curl, the providers and WebFetch read the cookie-setting page
// (`/nechk.html?r=...`) instead of the listing or posting: on 2026-12-09 every
// Net-Empregos posting in a batch run failed "JD unavailable" that way.
import { pass, fail } from './helpers.mjs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { siteCookieFor } from '../lib/site-cookies.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'lib/site-cookies.mjs');

console.log('\nlib/site-cookies.mjs');

const cases = [
  ['https://www.net-empregos.com/16250392/lab-technician/', 'nechk=1', 'a posting page'],
  ['https://www.net-empregos.com/pesquisa-empregos.asp?chaves=python', 'nechk=1', 'a search page'],
  ['https://net-empregos.com/', 'nechk=1', 'the bare domain'],
  ['https://WWW.NET-EMPREGOS.COM./x/', 'nechk=1', 'an upper-case host with a trailing dot'],
  ['http://www.net-empregos.com/x/', 'nechk=1', 'plain http'],
  ['https://notnet-empregos.com/', '', 'a host that only ends with the same letters'],
  ['https://net-empregos.com.evil.example/', '', 'the domain as a prefix of another host'],
  ['https://www.itjobs.pt/oferta/1/x', '', 'another board'],
  ['ftp://www.net-empregos.com/', '', 'a non-http scheme'],
  ['not a url', '', 'a string that is not a URL'],
];
for (const [url, want, what] of cases) {
  const got = siteCookieFor(url);
  if (got === want) pass(`siteCookieFor: ${what} → ${JSON.stringify(want)}`);
  else fail(`siteCookieFor: ${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

{
  const r = spawnSync(process.execPath, [CLI, 'https://www.net-empregos.com/1/x/'], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout === 'nechk=1') pass('CLI prints the cookie for a Net-Empregos URL, nothing else');
  else fail(`CLI Net-Empregos: status ${r.status}, stdout ${JSON.stringify(r.stdout)}`);
}
{
  const r = spawnSync(process.execPath, [CLI, 'https://example.com/'], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout === '') pass('CLI prints nothing for a host that needs no cookie');
  else fail(`CLI other host: status ${r.status}, stdout ${JSON.stringify(r.stdout)}`);
}
{
  const r = spawnSync(process.execPath, [CLI, 'javascript:alert(1)'], { encoding: 'utf8' });
  if (r.status === 2 && r.stdout === '') pass('CLI exits 2 on a non-http(s) URL');
  else fail(`CLI bad URL: status ${r.status}, stdout ${JSON.stringify(r.stdout)}`);
}
for (const flag of ['--help', '-h']) {
  const r = spawnSync(process.execPath, [CLI, flag], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout.startsWith('Usage: node lib/site-cookies.mjs')) pass(`CLI ${flag} prints usage and exits 0`);
  else fail(`CLI ${flag}: status ${r.status}, stdout ${JSON.stringify(r.stdout)}`);
}
