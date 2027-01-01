// A posting day a source prints is the same day on every machine. scan.mjs
// stores the UTC day of postedAt and compares it with UTC midnights.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { postedDateMs, postedMidnightMs } from '../../providers/_posted-date.mjs';
import amazon from '../../providers/amazon.mjs';
import { parseClearCompanyPage } from '../../providers/clearcompany.mjs';
import { parsePostedAt } from '../../providers/jobscz.mjs';
import { parseCriteria, parseJobsResponse } from '../../providers/talentlink.mjs';
import { parseTaleoResponse } from '../../providers/taleo.mjs';
import { parseVarbiFeed } from '../../providers/varbi.mjs';
import { buildPostedDateFilter, buildPostingAgeFilter } from '../../scan.mjs';

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

const realTz = process.env.TZ;
after(() => { if (realTz === undefined) delete process.env.TZ; else process.env.TZ = realTz; });

for (const zone of ['America/Los_Angeles', 'UTC', 'Europe/Prague', 'Asia/Kolkata', 'Pacific/Auckland']) {
  describe(`posting day read in ${zone}`, () => {
    const inZone = (name, run) => it(name, () => { process.env.TZ = zone; return run(); });

    inZone('every spelling of a day is that day, and never earlier than Date.parse reads it', () => {
      for (const text of [
        '2026-12-24', 'December 24, 2026', 'Dec 24, 2026', '2026-12-24T00:00:00',
        '2026-12-24T00:00:00Z', '2026-12-24T00:00:00.000+01:00', '2026-12-24T00:00:00-05:00',
        'Thu, 24 Dec 2026 00:00:00 +0100', 'Thu, 24 Dec 2026 00:00:00 GMT', '12/24/2026',
        'Dec 24, 2026, 12:00:00 AM',
      ]) {
        assert.equal(utcDay(postedDateMs(text)), '2026-12-24', text);
        assert.ok(postedDateMs(text) >= Date.parse(text), text);
      }
    });

    inZone('a clock time keeps its instant, and junk is no date', () => {
      for (const text of ['2026-12-24T17:59:02+01:00', 'Thu, 24 Dec 2026 00:30:00 +0100', '2026-12-24T09:15:00', '1970-01-01T00:00:00Z']) {
        assert.equal(postedDateMs(text), Date.parse(text), text);
      }
      for (const junk of ['', ' ', 'not a date', 'Z', '00:00:00 +0100', null, undefined, 20261224, {}]) {
        assert.equal(postedDateMs(junk), undefined, JSON.stringify(junk));
      }
    });

    inZone('amazon: a posting dated today passes --posted-after today, and max_posting_age_days: 1 all day', async () => {
      const [{ postedAt }] = await amazon.fetch(
        { name: 'Amazon', careers_url: 'https://www.amazon.jobs' },
        { maxPages: 1, fetchJson: async () => ({ hits: 1, jobs: [{ title: 'SDE', job_path: '/en/jobs/1/sde', posted_date: 'December 24, 2026' }] }) },
      );
      assert.equal(utcDay(postedAt), '2026-12-24');
      assert.equal(buildPostedDateFilter('2026-12-24', null)(postedAt), true);
      for (const hour of [0, 12, 23]) {
        assert.equal(buildPostingAgeFilter(1, new Date(2026, 11, 24, hour).getTime())(postedAt), true, `at ${hour}:00`);
      }
    });

    inZone('a midnight in a named zone is that day, any other time keeps its instant', () => {
      for (const [timeZone, instant] of [['Europe/Berlin', '2026-12-23T23:00Z'], ['US/Eastern', '2026-12-24T05:00Z'], ['Asia/Kolkata', '2026-12-23T18:30Z']]) {
        assert.equal(utcDay(postedMidnightMs(Date.parse(instant), timeZone)), '2026-12-24', timeZone);
      }
      const evening = Date.parse('2026-12-23T22:30Z');
      for (const timeZone of ['Europe/Berlin', 'Nowhere/Land', '', undefined, null]) {
        assert.equal(postedMidnightMs(evening, timeZone), evening, String(timeZone));
      }
      const afterMidnight = Date.parse('2026-12-23T23:00:00.001Z');
      assert.equal(postedMidnightMs(afterMidnight, 'Europe/Berlin'), afterMidnight);
    });

    inZone('varbi: the feed stamps the day at Swedish midnight', () => {
      const item = '<item><title>Nurse</title><link>https://acme.varbi.com/en/what:job/jobID:1/</link><pubDate>Thu, 24 Dec 2026 00:00:00 +0100</pubDate></item>';
      const [job] = parseVarbiFeed(`<rss><channel><title>New jobs at Acme</title>${item}</channel></rss>`, { tenant: 'acme' });
      assert.equal(utcDay(job.postedAt), '2026-12-24');
    });

    inZone('taleo: a career section prints the day in its own format', () => {
      const board = { url: new URL('https://acme.taleo.net/careersection/ex/jobsearch.ftl'), section: 'ex' };
      const rows = ['Dec 24, 2026', '12/24/2026'].map((day, i) => ({ jobId: String(i), column: ['Engineer', 'Omaha', day] }));
      for (const job of parseTaleoResponse({ requisitionList: rows }, board, ['Requisition Title', 'Location', 'Posting Date'], 'Acme')) {
        assert.equal(utcDay(job.postedAt), '2026-12-24');
      }
    });

    inZone('talentlink: a row has its midnight and the time zone of the posting', () => {
      const row = (id, POSTINGTIMEZONE, instant) => ({ id, jobFields: { jobTitle: 'Engineer', DPOSTINGSTART: Date.parse(instant), POSTINGTIMEZONE } });
      const jobs = [row(1, 'Europe/Warsaw', '2026-12-23T23:00Z'), row(2, 'Mexico/General', '2026-12-24T06:00Z')];
      const page = parseJobsResponse({ globals: { jobsCount: 2 }, jobs }, { detailPage: 'https://acme.example/details.html', company: 'Acme', locations: parseCriteria({}) });
      assert.deepEqual(page.jobs.map((job) => utcDay(job.postedAt)), ['2026-12-24', '2026-12-24']);
    });

    inZone('clearcompany: postedDate is a midnight with no zone', () => {
      const row = { positionTitle: 'Engineer', applyLink: 'https://jobs.clearcompany.com/careers/jobs/1/apply', postedDate: '2026-12-24T00:00:00' };
      assert.equal(utcDay(parseClearCompanyPage({ results: [row], totalCount: 1 }, 'Acme').jobs[0].postedAt), '2026-12-24');
    });

    inZone('jobscz: a card prints a day and a month', () => {
      // Seen two days later, in the first minutes of that day, and in the next year.
      for (const now of [new Date(2026, 11, 26, 9), new Date(2026, 11, 24, 0, 5), new Date(2027, 0, 5)]) {
        assert.equal(utcDay(parsePostedAt('24. prosince', now.getTime())), '2026-12-24', now.toString());
      }
    });
  });
}
