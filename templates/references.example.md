# References

Your list of professional references (user layer, opt-in). Copy this file to `data/references.md` and edit it. `data/` is gitignored, so the contact details of the people you list never leave your machine. The system never creates or fills it for you, and no update touches it.

Some application forms, mostly in public-sector, university, college and hospital hiring, require a minimum number of references before they let you submit. When `data/references.md` exists, the `apply` mode reads it at **Step 6a** and uses it only for those fields.

`Consent` is the only column the agent trusts:

- `yes`: you asked this person and they agreed to be listed. The agent may type this row into a form.
- `ask-first`: not asked yet, or only maybe. The agent never types it in; it tells you the row is waiting for your answer.
- `no`: they declined, or you do not want to use them again. Never used.

The agent never invents a referee, never reuses one person's details for another, and never contacts a referee for you. Write a person's details only if they gave them to you to share.

| Name | Relationship | Organization and dates | Contact | Consent | Notes |
|------|--------------|------------------------|---------|---------|-------|
| Dana Whitfield | Former manager | Example Co, 2022-2024 | dana.whitfield@example.com, 555-0100 | yes | example: can speak to reporting and process work; prefers email |
| Marcus Oyelaran | Course instructor | Example University, 2025 | m.oyelaran@example.edu | ask-first | example: asked once, said "maybe in January" |
| Priya Raman | Project collaborator | Example Open Source Project, 2025-present | priya@example.org | no | example: declined, do not list |
