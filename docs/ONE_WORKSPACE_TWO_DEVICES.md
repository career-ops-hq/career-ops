# Using one CareerOps workspace from two devices

This walkthrough sets up one authoritative CareerOps workspace on a host you control (for example a desktop, home server or spare laptop) and reaches it from a second device without copying the working directory back and forth. It is provider-neutral and adds no account, dependency, public service or startup change.

It builds on existing documents instead of repeating them: the [Data Contract](../DATA_CONTRACT.md) for what belongs to the user layer, the [web dashboard README](../web/README.md) for the dashboard's bind and origin guard, [DOCKER.md](../DOCKER.md) if the host runs Docker, and [SCRIPTS.md](SCRIPTS.md#backupmjs) for `backup.mjs`.

## What is shared, and what is not

The **workspace** is the user-layer data root (see the [Data Contract](../DATA_CONTRACT.md)): `cv.md`, `config/profile.yml`, `portals.yml`, `data/` (tracker, pipeline, scan history, chat history in `.career-ops-web/chats/`), `reports/`, `output/`, `jds/`, `interview-prep/`, `documents/` and `writing-samples/`. Both devices see the same files when they read the same data root.

These stay **per device or per client** and are never part of the shared workspace:

- `.env` files and API keys (the backup skips `.env` files; each machine or CLI supplies its own keys).
- AI CLI login sessions and config that live outside the data root, and dashboard browser storage (for example a remembered evaluation-options selection).
- Installed tools: Node.js, Playwright Chromium, the AI coding CLI, `node_modules/`, and any Docker image/container on the host.
- Template packs installed in a checkout outside the data root are not copied by `backup.mjs`; back that checkout up separately.

## 1. Install matching code on the host

Install the career-ops code at the release you want on the host (for example with `npx @santifer/career-ops init`, or `git clone` plus `npm install`; see [Quick Start](../README.md)). Install the same release on the other device if you also run scripts there.

Keep the **data root separate from the checkout** by setting `CAREER_OPS_DATA_DIR` (or `CAREER_OPS_ROOT`), or with a `.career-ops-data` marker file holding the path, as described in [Custom Data Directory](../DATA_CONTRACT.md#custom-data-directory). For example, on the host:

```bash
export CAREER_OPS_DATA_DIR=/srv/career-ops-data
```

Every script and the dashboard resolve the same data root from this value. If you run the dashboard as a service, `CAREER_OPS_DATA_DIR` is carried into the service when you install it; re-run the install after changing it (see the [web README](../web/README.md)).

## 2. Rehearse with synthetic data

Do not start with your real workspace. Create the separate data root, fill it with fictional records (an example CV, a fictional profile and a small tracker with two made-up rows), and confirm every step below with that data only. No public port is opened and no real CV or report enters the setup.

## 3. Pause local writes and back up the user layer

Before moving the authoritative copy to the host, stop anything that writes: close interactive sessions, and stop scheduled scans and the dashboard service on the old machine. Then back up the user layer from the checkout with `backup.mjs` (full behavior in [SCRIPTS.md](SCRIPTS.md#backupmjs)):

```bash
mkdir -p ~/Backups
node backup.mjs --dest ~/Backups/career-ops
```

`backup.mjs` requires the destination's parent folder to exist; create it first when it is missing.

`backup.mjs` copies the user layer listed in `USER_PATHS` and never deletes anything at the destination. It skips unchanged files, so a repeat run is cheap. It **never copies** `.env` files, `data/cache/`, lock/temp and editor swap files, `.git/` and `node_modules/` inside nested checkouts, symlinks and anything under a symlinked folder, or anything outside the user layer. Contacts (`data/Connections.csv`, `data/contacts.tsv`, `data/reply-candidates.json` and `.vcf` files) are copied only with `--include-contacts`, and that flag is refused with `--provider` unless you also pass `--allow-synced-contacts`. Recreate credentials by hand on whichever client needs them.

## 4. Keep the dashboard on loopback and tunnel from each device

The dashboard has **no login**: its bind is the access control. `npm start` and the login service bind `127.0.0.1` only, so reach it from the other device with an authenticated SSH port forward rather than by widening the bind:

```bash
# on the host, once
cd career-ops/web && npm ci && npm run build && npm start

# on the second device
ssh -L 3000:127.0.0.1:3000 you@host
```

Then open `http://localhost:3000` on the second device. SSH authenticates the connection; the dashboard itself is never exposed to the network.

Do **not** use `CAREER_OPS_WEB_ALLOWED_HOSTS` as login protection. It widens the bind and the host filter, and the [web README](../web/README.md#exposing-it-beyond-this-machine) says plainly why that is not authentication: once the port is reachable, everything the dashboard serves is reachable by anyone who can reach it and satisfy the host filter, and a client that can reach the port can send its own `Host` header. Keep loopback plus SSH.

If the host runs Docker, note that the image has **no AI coding CLI** ([DOCKER.md](../DOCKER.md)): agent modes still run in the CLI on your host, and batch mode cannot run inside the container. Run scripts through `./cops` so they use the container's Node and Chromium, and publish any port on `127.0.0.1` only.

## 5. Confirm both clients see the same change

With the host pointed at the data root and the tunnel open, make one synthetic change from the second device (for example, edit a made-up tracker row through the dashboard) and confirm the same change is visible on the host's dashboard and through the CLI. Only one device should write at a time: do not run scans, evaluations or updates on both devices against the same data root at once.

## 6. Test restoration before you rely on it

Back up, then restore into a **fresh directory**, never over a live data root:

1. Copy the backup contents into a new empty directory.
2. Point `CAREER_OPS_DATA_DIR` at that directory in a temporary shell.
3. Run `node doctor.mjs --check-data` (read-only) and `npm run verify` to confirm the tracker, report links and archived JDs parse.
4. Recreate by hand what the backup never copies: `.env` credentials, symlinked files and any template packs from outside the data root.
5. Repeat the synthetic-change check from step 5 against the restored copy.

## 7. Rolling back after cutover

If you move back to the old machine after the host has been in use, do not simply copy the old directory back over it. Stop new writes on both sides (close sessions, stop scheduled scans and the dashboard service), preserve any newer changes made on the host (tracker edits, reports, status history), reconcile those into one copy of the workspace, and only then resume local use. The same order applies if you abandon the host: stop writes first, keep the newer server-side changes, reconcile, then point the old machine at the reconciled data root.
