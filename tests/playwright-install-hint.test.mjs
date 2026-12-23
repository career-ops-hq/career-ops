// tests/playwright-install-hint.test.mjs — the "install Chromium" advice is
// NixOS-aware everywhere, not only in doctor.
//
// On NixOS the browsers `npx playwright install` downloads cannot start, so
// prescribing it sends the user in a loop. doctor already said so; the scripts
// that launch Chromium themselves still printed the install command. They now
// read their advice from lib/playwright-install-hint.mjs, and this test keeps
// the literal command out of their error messages.
import { pass, fail, ROOT } from './helpers.mjs';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  PLAYWRIGHT_INSTALL_COMMAND,
  isNixOS,
  playwrightInstallFix,
  playwrightInstallHint,
} from '../lib/playwright-install-hint.mjs';

console.log('\nlib/playwright-install-hint.mjs — NixOS-aware Chromium advice');

function check(condition, passMessage, failMessage) {
  if (condition) pass(passMessage);
  else fail(failMessage);
}

check(
  isNixOS({ exists: (p) => p === '/etc/NIXOS' }) === true
    && isNixOS({ exists: () => false }) === false,
  'isNixOS reads the /etc/NIXOS marker',
  'isNixOS did not follow the /etc/NIXOS marker',
);

const hint = playwrightInstallHint({ nixos: false });
check(
  hint === `run \`${PLAYWRIGHT_INSTALL_COMMAND}\``,
  'off NixOS the hint is the install command',
  `off NixOS the hint was ${JSON.stringify(hint)}`,
);

const nixHint = playwrightInstallHint({ nixos: true });
check(
  nixHint.includes('nix develop') && nixHint.includes('docs/NIXOS.md') && !nixHint.startsWith('run `npx'),
  'on NixOS the hint points at the dev shell, not the install command',
  `on NixOS the hint was ${JSON.stringify(nixHint)}`,
);

check(
  playwrightInstallFix({ nixos: false }) === `Run: ${PLAYWRIGHT_INSTALL_COMMAND}`
    && playwrightInstallFix({ nixos: true }).startsWith('On NixOS, run career-ops inside the flake dev shell'),
  'doctor\'s full-sentence fix keeps both forms',
  'doctor\'s full-sentence fix changed shape',
);

// The scripts that launch Chromium on their own must not hardcode the command
// in their advice: on NixOS it is the wrong fix.
for (const script of ['check-liveness.mjs', 'scan.mjs', 'scan-ats-full.mjs', 'doctor.mjs']) {
  const source = readFileSync(join(ROOT, script), 'utf8');
  const hardcoded = source.split('\n')
    .map((line, i) => [i + 1, line])
    .filter(([, line]) => line.includes(PLAYWRIGHT_INSTALL_COMMAND) && !line.trim().startsWith('//'));
  check(
    hardcoded.length === 0 && source.includes('./lib/playwright-install-hint.mjs'),
    `${script} takes its Chromium advice from lib/playwright-install-hint.mjs`,
    `${script} hardcodes "${PLAYWRIGHT_INSTALL_COMMAND}" at line(s) ${hardcoded.map(([n]) => n).join(', ') || '(none)'} or does not import the hint`,
  );
}
