# G4 remainders validation record (2026-11-14)

Branch `main` at `68cfc9f` plus uncommitted changes (nothing committed, pushed, dispatched or deployed). Windows 11,
Node 24, pnpm 9.15.9, Python + Playwright, Docker, PostgreSQL image `postgres:17-alpine`, Keycloak 26.4.
Scope: ownership transfer, restore of a removed member, member personal-data erasure (request + operator script)
and exports above 3.5 MB, all behind `NAVYIX_LIFECYCLE_ENABLED`. Billing was not addressed. Design and rules are in
`docs/DATA_LIFECYCLE.md`. Only commands actually executed are listed.

## Executed evidence

| Command | Result |
| --- | --- |
| `node scripts/test-workspace.mjs` | 1179 tests, **1168 passed, 0 failed, 11 skipped**, 71 files (baseline 1166/1156/0/10; the extra skip is the new live suite without a database — it ran in the strict lab) |
| `pnpm lint` / `pnpm typecheck` / `pnpm build` | exit 0 / exit 0 / exit 0 |
| `pnpm audit --prod` | No known vulnerabilities found |
| `python tests/members_browser.py` | 28/28 checks, no page errors (offline component, synthetic API; includes a > 3.5 MB download) |
| `python tests/run_browser_matrix.py` | 36/36 (12 suites × Chromium, Firefox, WebKit) |
| `python tests/accessibility_audit.py` | 192 scans, 50 screens, **violating rules: none**, design-token contrast failures: none |
| `node scripts/integration-lab.mjs --run --full --report .navyix/g4r-integration-full-2026-11-14.json` | run `fa9b0389-a41a-474e-9e63-31c532ef7151`, `requested-checks-passed`, TAP **115/115**, fullBuild passed, container removed |
| `node scripts/connected-lab.mjs --run --report .navyix/g4r-connected-lab-iter1-2026-11-14.json` | run `2fcc5dc4-189c-495c-a183-b41a90f409cc`, `requested-checks-passed`, **45/45** (41 earlier + 4 new), containers removed |

### New connected-lab checks (real Keycloak sign-in, real API + Next production build, Chromium)

| Check | Trace |
| --- | --- |
| member-restore | Owner restored the removed invitee in the UI; invitee signed in again: org A as VIEWER, 0 projects; SQL role VIEWER, active, 0 active project grants, 1 restore audit row |
| ownership-transfer | Owner → invitee in the UI: invitee OWNER, former owner ADMIN, 1 owner; former owner's export → 404. Invitee (own sign-in) transferred back in the UI: 1 owner throughout; 2 audit rows with correct actor/target |
| member-erasure | Owner removed the member and recorded an erasure request in the UI; operator script dry run (plan `pseudonymise`, 1 invitation, no change) then confirmed execute with `--allow-early`: email pseudonymised, issuer/subject unlinked, account inactive, 0 rows with the original email; md5 of all pre-existing org audit rows unchanged; 1 completion row (actor NULL). Invitee signed in again: directory empty, org request 404 |
| export-large | 5 × 900 KB saved assessments seeded by admin SQL; the browser download was **4,536,939 bytes**, format `/2`, org A only, no token hash/codes/erased email; 2 export audit rows in total; seed rows deleted afterwards |

### Strict live SQL (`packages/server/test/lifecycle-remainders-live.test.mjs`, in the 115 above)

Flags in the listing; transfer: admin denied, self, suspended target and stale revision refused, atomic hand-over,
former owner cannot replay or export; **two concurrent transfers by one owner → exactly one succeeds, one owner
remains**; restore as VIEWER without project grants, admin denied; erasure request only after removal, stale
revision, duplicate and restore-while-open refused, cancel and re-request, audit sequence; runtime role cannot read
or complete erasure requests or run the script; operator dry run, wrong confirmations, cooling-off, execute,
existing audit rows deep-equal before/after, second processing refused; `retain-shared` keeps an identity used by
another organization; export of > 3.5 MB, one audit row, pages refused without an audited header in the same
transaction, > 12 MB stored → 413 and not audited. The existing `lifecycle-live` suite was updated for format `/2`.

## Security-review follow-up (same day, re-executed)

Fixes: (1) after a completed erasure the organization's member list and export show only the pseudonym
`erased-<user id>@erased.invalid`, also when the identity is shared with another organization (which keeps its real
view); (2) `export`/`export.page` take no organization row lock (serializable snapshot keeps the export consistent;
mutations keep `FOR UPDATE`); (3) API export transaction timeout 50 s (< 60 s boundary < 90 s client).

| Command | Result |
| --- | --- |
| `node scripts/test-workspace.mjs` | 1179 tests, 1168 passed, 0 failed, 11 skipped |
| `pnpm lint` / `pnpm typecheck` / `pnpm build` | exit 0 / exit 0 / exit 0 |
| `python tests/members_browser.py` | 28/28, no page errors |
| `node scripts/integration-lab.mjs --run --full --report .navyix/g4r2-integration-full-2026-11-14.json` | run `585e6be9-051c-4f4c-a7f0-50b79c694c64`, TAP 115/115 (live test now asserts org A pseudonym in list + export, org B real email), fullBuild passed, container removed |
| `pnpm build` then `node scripts/connected-lab.mjs --run --report .navyix/g4r2-connected-lab-2026-11-14.json` | run `bafa05f3-ccc6-4eef-8cb4-9656858d695a`, 45/45, containers removed; large export 4,536,935 bytes |

Not re-run after the follow-up: browser matrix, accessibility audit, `pnpm audit --prod` (UI change was badge/label text only).
Still showing a shared identity's real email in this organization (outside lifecycle code, not fixed): project Team
access list and AI approval/run/decision `createdBy`/`decidedBy`.

## Failures and flakiness

- First quick integration run (`.navyix/g4r-integration-debug1-2026-11-14.json`, kept): 2 failures — the existing
  live test still asserted export format `/1`. Fixed the assertion; all later runs passed.
- No flaky results observed; each final command ran once and passed.

## NOT proven

- Production identity provider, HTTPS public origin, non-superuser RLS-exempt operator role (scripts ran as the
  disposable `postgres` superuser), the 72-hour cooling-off in real time (`--allow-early` used).
- Exports near the 12 MB stored / 15 MB document / 16 MB boundary limits (largest executed: ~4.5 MB), memory and
  latency under load, concurrent exports.
- Concurrency beyond the single two-transfer race; transfer/restore races between two different owners.
- Erasure of free text people typed into workflow records, backups, identity-provider accounts and logs (out of
  scope by design). Legal adequacy of the erasure/pseudonymisation policy.
- Large exports and the new controls in Firefox/WebKit against the real backend (matrix is offline/synthetic).
