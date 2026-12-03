// Local-parser fixture board for staffing_agency_filter (#8148). Five postings,
// all fictional-URL except the agency hosts the test lists:
//   1 "Michael Page"                  listed by name, and by host (note already set)
//   2 "Acme Corp" on michaelpage.com  listed by host only: the company is the employer
//   3 "Apex Systems International"    NOT listed: names match whole, never by substring
//   4 "Acme Corp" on its own site     not an agency
//   5 "MORGAN  McKinley"              listed as "Morgan McKinley": case and spacing fold
const job = (slug, company, host, extra = {}) => ({
  title: `${slug} Engineer`,
  url: `https://${host}/jobs/${slug.toLowerCase()}`,
  company,
  location: 'Remote',
  ...extra,
});

console.log(JSON.stringify([
  job('One', 'Michael Page', 'www.michaelpage.com', { note: 'curated' }),
  job('Two', 'Acme Corp', 'uk.michaelpage.com'),
  job('Three', 'Apex Systems International', 'boards.example.net'),
  job('Four', 'Acme Corp', 'careers.acme.example'),
  job('Five', 'MORGAN  McKinley', 'jobs.example.org'),
]));
