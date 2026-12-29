# Career-Ops × Meta Muse Apply Packet

`meta-muse-packet.mjs` turns a `career-ops` evaluation report into a review-ready **Meta Muse Apply Packet** (JSON + Markdown) so Meta Muse (Secure VM + Sentinel) can stage and prefill applications overnight using `career-ops` rules — **without unattended auto-submission or plaintext credential storage**.

## Safety Guarantees

1. **Human-in-the-Loop only (`submit: false`, `autoSubmitAllowed: false`).** There is no `--submit` flag. Meta Muse stops before Submit/Send/Apply and pauses for explicit Sentinel human approval.
2. **Pre-inspection privacy consent (`requirePreInspectionConsent: true`).** Before the first live form read/snapshot, Meta Muse must obtain explicit candidate consent and offer private completion (so referee details on screen are not exposed without permission, matching `modes/apply.md`).
3. **CAPTCHA safety (`captchaPolicy: "stop_and_hand_off"`).** Never clicks, solves, waits out, or bypasses CAPTCHAs.
4. **References-only credentials & secret redaction (`credentialsPolicy: "references_only_no_plaintext"`).** Only non-secret vault/keychain/env pointers are accepted:
   - `env:VARIABLE_NAME`
   - `keychain:service/account`
   - `muse-vault:alias`
   - `1password:vault/item`
   Raw API keys, Bearer tokens, JWTs, private key blocks, URLs with embedded credentials, and path traversal (`..`) are rejected without echoing back the supplied value. Any secret-like pattern detected inside a report's Section H draft answer is redacted to `[REDACTED_SECRET_PATTERN]` and blocks staging.
5. **Grounded in shared `career-ops` helpers.** Reuses `loadMachineSummary` (archive-aware), `parseDraftAnswersBlockH` (archive-bounded, localized `## H)`), `resolveBlocklistPath`, `resolveTrackerPath` (honoring `CAREER_OPS_TRACKER` and legacy root-level `applications.md`), `tracker-parse.mjs` (localized headers from `tracker-aliases.json`), `normalizeCompany`, `postingUrlRelation` (exact normalized posting identity), and canonical symlink-safe containment checks.
6. **Live preflight re-check & stable packet IDs.** Preflight results in the packet are a snapshot (`snapshotOnly: true`); Meta Muse must re-run current blocklist and cross-channel checks when acting or retrying. Written packets include a deterministic `packetId` hash in the filename and are published atomically via `writeFileAtomic`.

## URL Policy

- `https://` is required for all remote apply URLs.
- Plain `http://` is accepted **only** for loopback hosts (`localhost`, `127.0.0.1`, `::1`).
- URLs with embedded credentials (`user:pass@host`) are always rejected.
- Passing `--url` that resolves to a different posting identity than the report URL triggers a `report_url_mismatch` blocker.

## Usage

Dry-run to stdout (JSON):

```bash
node meta-muse-packet.mjs --report reports/001-acme-2026-12-28.md --url https://boards.greenhouse.io/acme/jobs/123
```

Write both JSON and Markdown packet files under `output/meta-muse-packets/`:

```bash
node meta-muse-packet.mjs \
  --report reports/001-acme-2026-12-28.md \
  --url https://boards.greenhouse.io/acme/jobs/123 \
  --pdf output/acme-cv.pdf \
  --cred-ref muse-vault:greenhouse-login \
  --cred-ref env:ATS_EMAIL \
  --write
```

Via npm script:

```bash
npm run muse:packet -- --report reports/001-acme-2026-12-28.md --write
```

## Status Values

- `blocked` — one or more preflight blockers fired (blacklist hit/unreadable, unknown/confidential company such as `?`, missing apply URL, `--url` posting mismatch, duplicate tracker row, or redacted secret-like draft answer). Do not stage until resolved.
- `needs_review` — ready for Meta Muse Secure VM to request pre-inspection consent, re-verify current preflight, prefill grounded fields, upload the tailored PDF, and pause for Sentinel approval before Submit.
