---
name: career-ops-interview-prep
description: "Full interview prep package — pass a company and role, e.g. /career-ops-interview-prep Acme \"Backend Engineer\""
---

# Run Full Interview Prep

Run full interview prep for the following company and role:

$ARGUMENTS

Load the career-ops skill:

```javascript
skill({ name: "career-ops" })
```

Then run the `interview-prep` mode for that company and role. It saves the report to `interview-prep/{company-slug}-{role-slug}.md` under the data root; `/career-ops-interview-intel` shows a saved one without researching again.
