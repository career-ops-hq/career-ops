# Career-Ops × Meta Muse Apply Packet

`meta-muse-packet.mjs` turns a `career-ops` evaluation report into a review-ready **Meta Muse Apply Packet** (JSON + Markdown) so Meta Muse (Secure VM + Sentinel) can stage and prefill applications overnight using `career-ops` rules — **without unattended auto-submission or plaintext credential storage**.

## Safety Guarantees

1. **Human-in-the-Loop only (`submit: false`, `autoSubmitAllowed: false`).** There is no `--submit` flag. Meta Muse stops before Submit/Send/Apply and pauses for explicit Sentinel human approval.
2. **CAPTCHA safety (`captchaPolicy: "stop_and_hand_off"`).** Never clicks, solves, waits out, or bypasses CAPTCHAs.
3. **References-only credentials (`credentialsPolicy: "references_only_no_plaintext"`).** Only non-secret vault/keychain/env pointers are accepted:
   - `env:VARIABLE_NAME`
   - `keychain:service/account`
   - `muse-vault:alias`
   - `1password:vault/item`
   Raw API keys, Bearer tokens, JWTs, private key blocks, URLs with embedded credentials, and path traversal (`..`) are rejected.
4. **Grounded in `career-ops` artifacts.** Preflight checks reuse the repository's blacklist precedence (`CAREER_OPS_BLOCKLIST` > `CAREER_OPS_BLACKLIST` > `data/blocklist.md` > `data/blacklist.md`), duplicate/cross-channel detection against `data/applications.md`, knock-out reminders, and Section H draft answers from the report.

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

- `blocked` — one or more preflight blockers fired (blacklist hit/unreadable, missing company, missing apply URL, or duplicate tracker row). Do not stage until resolved.
- `needs_review` — ready for Meta Muse Secure VM to prefill grounded fields, upload the tailored PDF, and pause for Sentinel approval before Submit.
