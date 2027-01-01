import { readFileSync, writeFileSync } from 'node:fs';

function patch(file, from, to) {
  const text = readFileSync(file, 'utf8');
  if (text.includes(to)) { console.log('already patched:', file); return; }
  if (!text.includes(from)) throw new Error('pattern not found in ' + file);
  writeFileSync(file, text.replace(from, to));
}

patch('docs/ONE_WORKSPACE_TWO_DEVICES.md',
  "A profile named by `CAREER_OPS_PROFILE` outside the data root is not copied either; back it up separately.",
  "A profile named by `CAREER_OPS_PROFILE` is not copied either, even one inside the data root (for example `<data root>/config/lane.yml`), because `backup.mjs` copies only `config/profile.yml`. Copy the active profile onto the host separately and set `CAREER_OPS_PROFILE` to its path there (including in the dashboard's environment), so the host does not fall back to a stale default profile.");
