// tests/fixtures/old-board-posting.mjs — a tracked company's own board.
//
// One posting dated well outside any sane age window, one dated three days ago.
// Used by tests/scan-board-age-exempt.test.mjs; no network involved.
const DAY = 86_400_000;
console.log(JSON.stringify([
  { title: 'Staff Engineer', url: 'https://fixture-board.example/jobs/501', company: 'Fixture Board Co', location: 'Remote', postedAt: Date.parse('2025-06-02T00:00:00Z') },
  { title: 'Data Engineer', url: 'https://fixture-board.example/jobs/502', company: 'Fixture Board Co', location: 'Remote', postedAt: Date.now() - 3 * DAY },
]));
