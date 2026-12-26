// tests/fixtures/redated-board.mjs — a local-parser fixture board (#8748).
//
// One posting that the board dates two days ago, as a board does after it
// bumps or refreshes a listing. The suite seeds scan-history with an older
// date for the same URL. Used by tests/scan-posting-age-history.test.mjs; no
// network involved.
console.log(JSON.stringify([
  {
    title: 'Platform Engineer',
    url: 'https://boards.example.com/redated/8748',
    company: 'Fixture Redate',
    location: 'Berlin, Germany',
    postedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  },
]));
