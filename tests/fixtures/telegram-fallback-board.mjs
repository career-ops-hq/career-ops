// tests/fixtures/telegram-fallback-board.mjs — local-parser fixture emitting
// Telegram post-permalink fallback jobs (the opt-in post_link_fallback shape)
// and the matching canonical employer posting, selected by FIXTURE_TG_MODE.
// Used by tests/scan-telegram-fallback-dedup.test.mjs; no network involved.
console.log(JSON.stringify(process.env.FIXTURE_TG_MODE === 'employer'
  ? [
    { title: 'Backend Engineer', url: 'https://acme.example/jobs/123', company: 'Acme', location: '' },
  ]
  : [
    { title: 'Backend Engineer', url: 'https://t.me/devjobs/12453', company: 'Acme', location: '' },
    { title: 'Backend Engineer', url: 'https://t.me/devjobs/12454', company: 'Acme', location: '' },
  ]));
