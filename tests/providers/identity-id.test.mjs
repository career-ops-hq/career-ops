// tests/providers/identity-id.test.mjs — _ids.mjs identityId(): the posting id as a
// listingIdentity part, or null when it is unusable there (never trimmed).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — identityId');

const { identityId } = await import(pathToFileURL(join(ROOT, 'providers/_ids.mjs')).href);
const check = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: ${JSON.stringify(got)}`));

check('number id', identityId(123), '123');
check('string id', identityId('abc'), 'abc');
for (const raw of [-1, 1.5, '', ' abc', 'a\nb']) {
  check(`unusable id ${JSON.stringify(raw)}`, identityId(raw), null);
}
