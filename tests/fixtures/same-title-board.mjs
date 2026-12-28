// tests/fixtures/same-title-board.mjs — a local-parser fixture board.
//
// Emits TWO different postings with the SAME title under the board's own name —
// the shape of a multi-employer feed that does not name the employer (a
// recruiting agency's ATS account), where identical titles are different
// employers' jobs. Used by tests/scan-aggregator-dedup.test.mjs; no network
// involved.
console.log(JSON.stringify([
  { title: 'Backend Engineer', url: 'https://fixture-feed.example/jobs/101', company: 'Fixture Feed', location: '' },
  { title: 'Backend Engineer', url: 'https://fixture-feed.example/jobs/102', company: 'Fixture Feed', location: '' },
]));
