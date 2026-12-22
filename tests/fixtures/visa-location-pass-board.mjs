// tests/fixtures/visa-location-pass-board.mjs — a local-parser fixture board.
//
// Four roles for visa_filter.location_pass: an Ontario role whose JD never
// names the city or sponsorship, an Ontario role whose JD refuses sponsorship,
// a role elsewhere that offers sponsorship, and a role elsewhere that says
// nothing. Used by tests/scan-visa-location-pass.test.mjs; no network involved.
console.log(JSON.stringify([
  { title: 'Lead Software Engineer', url: 'https://boards.example.com/fixture/3001', company: 'Fixture Telematics', location: 'Oakville, Ontario - Canada', description: 'Lead the team that builds our fleet data platform.' },
  { title: 'Backend Software Engineer', url: 'https://boards.example.com/fixture/3002', company: 'Fixture Telematics', location: 'Toronto, ON', description: 'Build our APIs. We are unable to sponsor visas for this role.' },
  { title: 'Platform Software Engineer', url: 'https://boards.example.com/fixture/3003', company: 'Fixture Telematics', location: 'Berlin, Germany', description: 'Run our clusters; we offer visa sponsorship.' },
  { title: 'Data Software Engineer', url: 'https://boards.example.com/fixture/3004', company: 'Fixture Telematics', location: 'Austin, TX', description: 'Own the warehouse.' },
]));
