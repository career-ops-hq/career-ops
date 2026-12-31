// A --liveness sweep holds unverified matches in its checkpoint. A resume
// without --liveness would save them unverified, so it is refused.
import { pass, fail } from './helpers.mjs';
import { checkpointMismatch } from '../scan-ats-full.mjs';

const cp = { ats: ['lever'], limit: null, includeUndated: false, liveness: true };
const opts = { ats: ['lever'], limit: Infinity, includeUndated: false };

const refused = checkpointMismatch(cp, { ...opts, liveness: false });
if (/liveness/.test(refused ?? '')) pass('a non-liveness run cannot resume a liveness checkpoint');
else fail(`non-liveness resume of a liveness checkpoint was allowed: ${refused}`);

if (checkpointMismatch(cp, { ...opts, liveness: true }) === null) pass('a liveness run resumes a liveness checkpoint');
else fail('liveness resume was refused');

const { liveness, ...plain } = cp;
if (checkpointMismatch(plain, { ...opts, liveness: true }) === null) pass('a liveness run resumes a plain checkpoint');
else fail('liveness resume of a plain checkpoint was refused');
