// A title rejection pins a URL, so it is not recorded while another wording of
// the same posting is still undecided.
import { pass, fail } from './helpers.mjs';
import { titleRejectionsToRecord } from '../scan.mjs';

const rejected = [{ url: 'https://jobs.example.com/1' }, { url: 'https://jobs.example.com/2' }, { url: 'https://jobs.example.com/3' }];
const got = titleRejectionsToRecord(rejected, [{ url: 'https://jobs.example.com/1' }], [{ url: 'https://jobs.example.com/2' }]).map((o) => o.url);
if (got.length === 1 && got[0] === 'https://jobs.example.com/3') pass('a URL set aside by verification gets no skipped_title row');
else fail(`title rejections to record: ${JSON.stringify(got)}`);
