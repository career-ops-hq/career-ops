// lib/playwright-install-hint.mjs — what to tell a user whose Chromium is missing.
//
// The browsers `npx playwright install` downloads are dynamically linked against
// FHS library paths, so on NixOS they fail to start (libglib-2.0.so.0 not
// found). The flake dev shell points Playwright at nixpkgs' patched browsers
// instead, and is the only fix that works there. doctor.mjs knew this, but the
// scripts that launch Chromium themselves (check-liveness, scan --verify,
// scan-ats-full --liveness) and the updater still prescribed
// `npx playwright install chromium` on NixOS. Every one of them reads its advice
// from here, so the two cases cannot drift apart again.

import { existsSync } from 'node:fs';

const NIXOS_MARKER = '/etc/NIXOS';

/**
 * Whether this host is NixOS.
 *
 * @param {{ exists?: (path: string) => boolean }} [ctx] - test seam.
 * @returns {boolean}
 */
export function isNixOS(ctx = {}) {
  const exists = ctx.exists || existsSync;
  return exists(NIXOS_MARKER);
}

/** The command that installs Playwright's Chromium on a host that can run it. */
export const PLAYWRIGHT_INSTALL_COMMAND = 'npx playwright install chromium';

/**
 * A short imperative clause for an error message, without a leading capital
 * or trailing period, for example: run `npx playwright install chromium`.
 *
 * @param {{ nixos?: boolean }} [ctx] - defaults to the current host.
 * @returns {string}
 */
export function playwrightInstallHint(ctx = {}) {
  const nixos = ctx.nixos ?? isNixOS();
  if (nixos) {
    return 'run inside the flake dev shell (`nix develop`), not `npx playwright install`, which downloads browsers NixOS cannot run; see docs/NIXOS.md';
  }
  return `run \`${PLAYWRIGHT_INSTALL_COMMAND}\``;
}

/**
 * The full sentence doctor prints as the fix for a missing Chromium.
 *
 * @param {{ nixos?: boolean }} [ctx] - defaults to the current host.
 * @returns {string}
 */
export function playwrightInstallFix(ctx = {}) {
  const nixos = ctx.nixos ?? isNixOS();
  if (nixos) {
    return 'On NixOS, run career-ops inside the flake dev shell (`nix develop`, or `direnv allow`) and re-enter it after `npm install`. Do not run `npx playwright install`: NixOS cannot run the browsers it downloads. See docs/NIXOS.md.';
  }
  return `Run: ${PLAYWRIGHT_INSTALL_COMMAND}`;
}
