# Using one CareerOps workspace from two devices

This walkthrough sets up one authoritative CareerOps workspace on a host you control (for example a desktop, home server or spare laptop) and reaches it from a second device without copying the working directory back and forth. It is provider-neutral and adds no account, dependency, public service or startup change.

It builds on existing documents instead of repeating them: the [Data Contract](../DATA_CONTRACT.md) for what belongs to the user layer, the [web dashboard README](../web/README.md) for the dashboard's bind and origin guard, [DOCKER.md](../DOCKER.md) if the host runs Docker, and [SCRIPTS.md](SCRIPTS.md#backupmjs) for `backup.mjs`.

## What is shared, and what is not

The **workspace** is the user-layer data root (see the [Data Contract](../DATA_CONTRACT.md)): `cv.md`, `config/profile.yml`, `portals.yml`, `data/` (tracker, pipeline and scan history), `.career-ops-web/chats/` (assistant chat history), `reports/`, `output/`, `jds/`, `interview-prep/`, `documents/` and `writing-samples/`. Both devices see the same files when they read the same data root; chat history is shared too because it lives at the data root (`<data root>/.career-ops-web/chats/`), not in browser storage.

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
unset CAREER_OPS_ROOT
node doctor.mjs --json   # confirm data_root is /srv/career-ops-data
```

`CAREER_OPS_ROOT` takes precedence over `CAREER_OPS_DATA_DIR` when both are set, so clear it with `unset CAREER_OPS_ROOT` (or set it to the intended directory) in each shell and in the dashboard's environment, and confirm `node doctor.mjs --json` reports `data_root` as the intended directory before continuing. Every script and the dashboard resolve the same data root from this value. If you run the dashboard as a service, `CAREER_OPS_ROOT` or `CAREER_OPS_DATA_DIR` is carried into the service when you install it; re-run the install after changing either and check `data_root` (see the [web README](../web/README.md)).

## 2. Rehearse with synthetic data

Do not start with your real workspace. Create the separate data root, fill it with fictional records (an example CV, a fictional profile and a small tracker with two made-up rows), and confirm every step below with that data only. No public port is opened and no real CV or report enters the setup.

## 3. Pause local writes and back up the user layer

Before moving the authoritative copy to the host, stop anything that writes: close interactive sessions, and stop scheduled scans and the dashboard service on the old machine. Then back up the user layer from the checkout with `backup.mjs` (full behavior in [SCRIPTS.md](SCRIPTS.md#backupmjs)):

```bash
mkdir -p ~/Backups
node backup.mjs --dest ~/Backups/career-ops-$(date +%Y%m%d-%H%M%S)
```

`backup.mjs` requires the destination's parent folder to exist; create it first when it is missing. Use a new, empty destination for each restore point, as in the command above: `backup.mjs` never deletes anything at the destination, so reusing a folder can copy files you have since deleted into the next restore. It skips unchanged files, so a repeat run into the same folder is cheap, but do not use that folder as a restore point.

`backup.mjs` copies the user layer listed in `USER_PATHS`. It **never copies** `.env` files, `data/cache/`, lock/temp and editor swap files, `.git/` and `node_modules/` inside nested checkouts, symlinks and anything under a symlinked folder, or anything outside the user layer. Contact and reference files (`data/Connections.csv`, `data/contacts.tsv`, `data/reply-candidates.json`, `data/references.md` including its consent records, and `.vcf` files) are copied only with `--include-contacts`; pass that flag if you want them restored on the host. `--include-contacts` is refused with `--provider` unless you also pass `--allow-synced-contacts`. Recreate credentials by hand on whichever client needs them. A profile named by `CAREER_OPS_PROFILE` is not copied either, even one inside the data root (for example `<data root>/config/lane.yml`): `backup.mjs` backs up only the `USER_PATHS` list in `update-system.mjs`, which includes `config/profile.yml` and no other profile file, so later backup runs omit it too. Put the active profile in every backup and restore point: either keep it at `<data root>/config/profile.yml` (the backed-up path: move it there, or keep an identical copy there), or copy it into each new backup folder right after `backup.mjs` runs, for example `mkdir -p ~/Backups/career-ops-<timestamp>/config && cp <data root>/config/lane.yml ~/Backups/career-ops-<timestamp>/config/lane.yml`. Then every restore point carries the current profile, and the host sets `CAREER_OPS_PROFILE` to that saved copy (for example `/srv/career-ops-data/config/lane.yml`), including in the dashboard's environment and in Compose when the host runs Docker (section 4), so the host does not fall back to a stale default profile. Do this for every backup, including the one used by the restore test in section 6.

Copy the backup's contents into the host's data root before starting the dashboard, using a new, empty directory (empty any synthetic rehearsal data first, and never copy over a live data root), for example with `rsync -a ~/Backups/career-ops-<timestamp>/ you@host:/srv/career-ops-data/` (replace `<timestamp>` with the folder created above, or use `scp -r`). Confirm on the host that `node doctor.mjs --json` reports `data_root` as `/srv/career-ops-data`.

Check the active tracker path before you rely on the backup. With `CAREER_OPS_TRACKER` unset, CareerOps reads `<data root>/data/applications.md`, falling back to the legacy `<data root>/applications.md` when only that file exists. Keep the active tracker directly in `data/`, at `<data root>/data/applications.md` with its history beside it at `<data root>/data/status-log.tsv`, and leave `CAREER_OPS_TRACKER` unset. The workspace root that report and PDF tooling uses (where `reports/`, `data/` and the PDF index are looked up) is the tracker's folder, or its parent only when that folder is named `data` (`resolveWorkspaceRoot` in `tracker-utils.mjs`). A tracker in `data/lane/` therefore makes that tooling look for `reports/` under `data/lane/`, so the tracker's `../reports/...` links no longer resolve and `npm run verify` reports missing reports. Do not clear those errors with `fix-report-links.mjs`: it rewrites the Report cell to `—`, losing the link to a report that is present.

If the tracker the backup restored at `<data root>/data/applications.md` is an inactive copy, first move it out of the way so nothing is lost: create `<data root>/data/archive/` and move the tracker there (for example `mv data/applications.md data/archive/applications.md` from the data root). A status log sits beside its tracker as `status-log.tsv` (`statusLogPath` in `tracker-utils.mjs`), so every tracker directly under `data/`, the active one included (for example `data/lane.md`), uses `data/status-log.tsv`: archive the restored `<data root>/data/status-log.tsv` with the inactive tracker only when the active tracker lives outside `data/` (for example the legacy `<data root>/applications.md` or a `<data root>/lane.md`, whose own status log is `<data root>/status-log.tsv`); otherwise leave it in place as the active status log. Then copy the active tracker to `<data root>/data/applications.md` and its `status-log.tsv` to `<data root>/data/status-log.tsv` (leave the log there if it is already the active one), and leave `CAREER_OPS_TRACKER` unset. Do this for a tracker that lived at the data root (for example the legacy `<data root>/applications.md` or a `<data root>/lane.md`, which `backup.mjs` does not copy because it copies only the paths under `data/`) and for a tracker named by `CAREER_OPS_TRACKER` outside the data root (which `backup.mjs` does not copy either); if that tracker's Report cells link to reports from its old workspace, restore those under `<data root>/reports/` too. Report cells written relative to the data root (`reports/123.md`) are resolved by `npm run verify` through its data-root fallback, but once the tracker is at `data/applications.md` a Markdown reader resolves them to `data/reports/123.md`; normalize those links to `../reports/123.md` while migrating, without clearing the Report cells. A non-default tracker already under `data/` (for example `<data root>/data/lane.md`) is copied by the backup, but with the variable unset CareerOps reads `data/applications.md`, so move it there the same way instead of keeping the variable set. Once the tracker is at `<data root>/data/applications.md`, run `npm run verify` on the host: it confirms every report link resolves (`All report links valid`). If it reports a missing report, correct the file layout or restore the report; do not rewrite the tracker cell.

## 4. Keep the dashboard on loopback and tunnel from each device

The dashboard has **no login**: its bind is the access control. `npm start` and the login service bind `127.0.0.1` only, so reach it from the other device with an authenticated SSH port forward rather than by widening the bind:

```bash
# on the host, from the checkout, once
unset CAREER_OPS_WEB_ALLOWED_HOSTS
cd web && npm ci && npm run build && npm start

# on the second device
ssh -L 3000:127.0.0.1:3000 you@host
```

Then open `http://localhost:3000` on the second device. SSH authenticates the connection; the dashboard itself is never exposed to the network.

Do **not** use `CAREER_OPS_WEB_ALLOWED_HOSTS` as login protection. It widens the bind and the host filter, and the [web README](../web/README.md#exposing-it-beyond-this-machine) says plainly why that is not authentication: once the port is reachable, everything the dashboard serves is reachable by anyone who can reach it and satisfy the host filter, and a client that can reach the port can send its own `Host` header. Keep loopback plus SSH. An inherited `CAREER_OPS_WEB_ALLOWED_HOSTS` widens the bind just the same, so clear it with `unset CAREER_OPS_WEB_ALLOWED_HOSTS` before starting the dashboard. If the dashboard is installed as a service, unset the variable in the shell and re-run the service install so the definition drops the value it carried, then check that the startup line in its log says `loopback only`.

If the host runs Docker, note that the image has **no AI coding CLI** ([DOCKER.md](../DOCKER.md)): agent modes still run in the CLI on your host, and batch mode cannot run inside the container. The default `docker-compose.yml` mounts only the checkout at `/app` and does not pass `CAREER_OPS_DATA_DIR`, so scripts started with `./cops` do not see the host's separate data root (they fall back to the checkout, or resolve a `.career-ops-data` marker inside the container to an unmounted path). To use the separate host data root, bind-mount it and set `CAREER_OPS_DATA_DIR` to its container-side path in `docker-compose.yml` (for example, add `- /srv/career-ops-data:/srv/career-ops-data` under `volumes` and `- CAREER_OPS_DATA_DIR=/srv/career-ops-data` under `environment`), recreate the container with `./cops down && ./cops up`, and confirm `./cops node doctor.mjs --json` reports that `data_root` before running other commands. Leave `CAREER_OPS_TRACKER` unset (section 3): the tracker sits at `/srv/career-ops-data/data/applications.md` inside the mounted data root, so the mount is enough for it, and Compose and `./cops` do not forward a host `CAREER_OPS_TRACKER` in any case. If you set `CAREER_OPS_PROFILE` on the host, also add `- CAREER_OPS_PROFILE=<container path to the profile>` under `environment` (for example `- CAREER_OPS_PROFILE=/srv/career-ops-data/config/lane.yml`), mount the profile too under `volumes` when it lies outside the mounted data root, and recreate the container so the host dashboard and `./cops` scripts use the same profile. Once that is in place, run scripts through `./cops` so they use the container's Node and Chromium, and publish any port on `127.0.0.1` only.

## 5. Confirm both clients see the same change

With the host pointed at the data root and the tunnel open, make one synthetic change from the second device (for example, edit a made-up tracker row through the dashboard) and confirm the same change is visible on the host's dashboard and through the CLI. Only one device should write at a time: do not run scans, evaluations or updates on both devices against the same data root at once.

## 6. Test restoration before you rely on it

Back up, then restore into a **fresh directory**, never over a live data root:

1. Copy the backup contents into a new empty directory. Make sure the active profile from section 3 is in the restore point: `config/profile.yml` when that is the profile in use, otherwise the copy saved in the backup (for example `<restored-dir>/config/lane.yml`). A backup taken without it cannot check the current profile, so copy the current profile in before continuing.
2. In a temporary shell, point `CAREER_OPS_DATA_DIR` at that directory, clear `CAREER_OPS_ROOT` (or set it to the restored directory, since it takes precedence), set `CAREER_OPS_PROFILE` to the active profile saved in the restore point (for example `<restored-dir>/config/profile.yml`, or `<restored-dir>/config/lane.yml` for a non-default profile saved there; it takes precedence over the data root), and leave `CAREER_OPS_TRACKER` unset with the tracker at `<restored-dir>/data/applications.md` and its `status-log.tsv` beside it. If the restore point's `data/applications.md` or `data/status-log.tsv` is an inactive copy, or the active tracker was named by `CAREER_OPS_TRACKER` or sat outside `data/`, place the active tracker there the same way as section 3 (move the inactive tracker to `<restored-dir>/data/archive/` first, archiving its status log only when the active tracker lives outside `data/`).
3. Run `node doctor.mjs --check-data` (read-only) and `npm run verify` to confirm the tracker, report links and archived JDs parse, and confirm `node doctor.mjs --json` reports `data_root` as the restored directory.
4. Recreate by hand what the backup never copies: `.env` credentials, symlinked files and any template packs from outside the data root.
5. Stop the dashboard started in step 4 (or the installed service). From the checkout root, move `web/.env.local` aside if it exists (`mv web/.env.local web/.env.local.test-aside`): the dashboard loads it and it may carry `CAREER_OPS_ROOT`, `CAREER_OPS_PROFILE` or `CAREER_OPS_TRACKER` overrides for the original workspace (see the [web README](../web/README.md)). Then start a new dashboard process from the checkout with `CAREER_OPS_ROOT` set to the restored directory, `CAREER_OPS_PROFILE` explicitly set to the restored workspace's active profile (the saved profile from step 1, for example `<restored-dir>/config/profile.yml` or `<restored-dir>/config/lane.yml`; leaving it unset falls back to `config/profile.yml`), `CAREER_OPS_WEB_ALLOWED_HOSTS` unset, and `CAREER_OPS_TRACKER` unset, for example `unset CAREER_OPS_WEB_ALLOWED_HOSTS; (cd web && CAREER_OPS_ROOT=<restored-dir> CAREER_OPS_PROFILE=<restored-dir>/config/profile.yml npm start)`. A running dashboard keeps the data root it was started with, so exporting the variable only in a temporary shell does not redirect it. Repeat the check from section 5 against this instance.
6. After the check, stop that test dashboard. From the checkout root (run `cd ..` if your shell is still in `web` from the step 5 example), restore `web/.env.local` if you moved it aside (`mv web/.env.local.test-aside web/.env.local`), and restart the original dashboard process or installed service with its original configuration (the host data root, not the restored directory), so later tunnel edits and host CLI writes use the intended data directory.

If the host runs Docker, run the restore checks in a one-off container instead of through `./cops`. `./cops` runs `docker compose exec` in the long-lived service container, which uses the `docker-compose.yml` settings for the live data root; the wrapper forwards no environment from your temporary shell (only its own `-e HOME`), so `CAREER_OPS_ROOT`, `CAREER_OPS_PROFILE` and `CAREER_OPS_TRACKER` set there never reach it, and a `data_root` check would still report the live workspace. Start a one-off container from the same image instead, bind-mount the restored directory and pass the restored settings with `-e` (an empty `-e CAREER_OPS_TRACKER=` clears any value Compose sets), for example from the checkout:

```bash
docker compose run --rm \
  -v /srv/career-ops-restore:/srv/career-ops-restore \
  -e CAREER_OPS_ROOT=/srv/career-ops-restore \
  -e CAREER_OPS_PROFILE=/srv/career-ops-restore/config/lane.yml \
  -e CAREER_OPS_TRACKER= \
  career-ops \
  sh -lc 'node doctor.mjs --check-data && npm run verify && node doctor.mjs --json'
```

Use the restored directory's own paths after `-v` and `-e` (for example `/srv/career-ops-restore/config/profile.yml` when the active profile is `config/profile.yml`), and confirm `node doctor.mjs --json` reports `data_root` as `/srv/career-ops-restore`. For step 5, start the test dashboard the same way you start it on this host, but in a one-off container with the same `-v` and `-e` options, plus `-p 127.0.0.1:3000:3000` when you test through the SSH tunnel, so it reads the restored directory and the restored profile. Inside the container the dashboard must not bind loopback, because loopback in the container's network namespace is not reachable from the host and the published port would connect to nothing: add `-e CAREER_OPS_WEB_ALLOWED_HOSTS=<container hostname>` (for example the Compose service name `career-ops`). `0.0.0.0` is refused as an allowed host, and a hostname the launcher cannot resolve makes the bind fall back to every interface, while a request arriving through the forwarded port still carries `Host: localhost`, which the guard admits; the published host port stays on `127.0.0.1` as the whole access control there (see [Exposing it beyond this machine](../web/README.md#exposing-it-beyond-this-machine)). The running service, its Compose settings and the live data root stay as they are; `docker compose run` creates its own one-off container next to the running service.

## 7. Rolling back after cutover

If you move back to the old machine after the host has been in use, do not simply copy the old directory back over it. Stop new writes on both sides (close sessions, stop scheduled scans and the dashboard service), preserve any newer changes made on the host (tracker edits, reports, status history), reconcile those into one copy of the workspace, and only then resume local use. The same order applies if you abandon the host: stop writes first, keep the newer server-side changes, reconcile, then point the old machine at the reconciled data root.
