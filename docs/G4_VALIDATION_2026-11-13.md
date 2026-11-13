# G4 validation record — customer lifecycle (2026-11-13)

Branch `main` at `734077a` plus the uncommitted changes listed at the end (nothing committed, pushed or
dispatched). Windows 11 host, Node 24.18.0, pnpm 9.15.9, Python 3.14.7 + Playwright 1.61.0, Chromium
149.0.7827.55, Docker Engine 29.9.3, OpenSSL 3.5.9, Prisma 6.19, Next 15.5.29, PostgreSQL image
`postgres:17-alpine` (`sha256:d3244e8c…5065`), Keycloak `quay.io/keycloak/keycloak:26.4` (26.4.7).

DELIVERY_PLAN G4 exit evidence: "invited customer can onboard without an operator distributing organization
UUIDs; misuse, replay, revocation and ownership-loss scenarios are tested." Both parts were executed (below).
Billing/commercial policies were **not** addressed (they require separate confirmation).

## Executed evidence

### Connected lab — real Keycloak sign-in, real Nest API + Next production build, Chromium

```sh
pnpm build
node scripts/connected-lab.mjs --run --report .navyix/g4-connected-lab-iter3.json
```

Run `d28539d1-3a52-40be-bac6-73b74fc342b2`, 17:26:19–17:28:02 UTC, exit 0, status `requested-checks-passed`:
**36 declared checks, 36 passed, 0 failed, 0 not run** (the 25 G3 checks + 11 G4 checks). Cleanup: both
labelled containers removed. Report and artifacts (screenshots, `organization-export.json`) are git-ignored
under `.navyix/`. Two earlier runs (`iter1`, `iter2`) failed and are kept unmodified; see "Bugs found".

| G4 check | Result / trace |
| --- | --- |
| invite-create | Owner created the invitation on the Invitations screen; stored row `pending`, role VIEWER, only a SHA-256 hash (code not present in the table) |
| invite-accept | `inviteeA` (Keycloak user, **no** `User`/`Membership` row) signed in, pasted the code, reviewed, accepted; directory then lists only “Lab Org A” as VIEWER; 0 projects visible. No organization UUID was given to the user |
| invite-replay | Same recipient, new request ID → 404 INVITATION_UNAVAILABLE; the same code used by another verified account (`revokedA`) → 404; org A membership count unchanged (5) |
| invite-revoked | Owner revoked via the confirmation dialog; recipient preview 404, accept 404 |
| invite-expired | Expiry simulated by shifting `created_at`/`expires_at` by 4 days (administrative SQL); preview 404, accept 404 |
| member-suspend | Owner suspended `inviteeA` on Members & data → invitee's next request `GET projects` 404 and directory empty; reactivation → 200 |
| member-remove | Removed → 404; PostgreSQL: status `removed`, `Membership.active=false`, 0 active project grants, audit `[suspend, reactivate, remove]` |
| last-owner | Sole owner's own row is not changeable and has no controls; API suspend/remove of self → 409 LAST_OWNER; still active |
| lifecycle-foreign-denied | Org B owner on org A members/usage/export/suspend/deletion-request → all 404 NOT_FOUND, no data; no deletion request created; target still active |
| usage-screen | Card shows projects 1 / active members 4, equal to the SQL counts |
| export-download | Real browser download, 51,888 bytes, org A only (no org B ID/name), no token hashes or codes, 1 project, 5 members; one `organization.export` audit row |

The invitee had no project grant in this journey, so "0 active project grants after removal" is trivially true
here; revocation of existing project grants on removal is proven by the live SQL suite below.

### Strict integration lab (disposable PostgreSQL, restricted runtime role)

```sh
node scripts/integration-lab.mjs --run --full --report .navyix/g4-integration-full-2026-11-13.json
```

Run `5c7a2eb5-8d7d-4d75-9cb2-f03504a9d340`, exit 0, status `requested-checks-passed`: TAP **94 tests, 94
passed, 0 failed, 0 skipped** (includes the new `packages/server/test/lifecycle-live.test.mjs`, 13 tests);
`fullBuild: passed` (verify-workspace `--full`: build, typecheck, lint, regression). Container removed.

`lifecycle-live.test.mjs` covers against real SQL/RLS: owner/admin listing, viewer and foreign denial; usage
from real rows; suspension denying `WorkflowService` on the next call, idempotent replay, request-ID reuse
conflict, stale revision conflict, invalid transition, audit row, reactivation restoring access; admin vs
owner/admin (ROLE_FORBIDDEN), self change (SELF_CHANGE), last owner (LAST_OWNER) with one and two owners;
a suspended admin cannot replay an earlier result; removal refusing to orphan a project
(SOLE_PROJECT_ADMIN) then revoking project grants permanently; cross-tenant member change/export denied;
owner-only export content (no token hash, no foreign rows) and audit; deletion request needs the slug and an
owner, one open request, cancel, re-request; runtime role cannot read lifecycle tables, `SET ROLE` the executor
or run the purge; operator purge: dry run counts, wrong slug and cooling-off refused, `--allow-early` purge
removes only that organization and orphaned identities, the other organization intact.

### Regression and quality gates (final tree)

| Command | Result |
| --- | --- |
| `node scripts/test-workspace.mjs` | 1118 tests, **1109 passed, 0 failed, 9 skipped**, 63 files (baseline 1088/1080/0/8; +30 tests; the extra skip is `lifecycle-live` without a database — it ran in the strict lab) |
| `pnpm lint` | exit 0 |
| `pnpm typecheck` | exit 0 |
| `pnpm build` | exit 0 (`/workspace/members` route built) |
| `python tests/members_browser.py` | 21/21 checks, no page errors (offline component, synthetic API) |
| `python tests/invitations_browser.py` | 24/24 checks (unchanged screen, re-run after the boundary fix) |

## Bugs found

1. **Invitation acceptance shown as an uncertain write (product bug, fixed).** Recipient verification is
   rate limited per subject (1 s, `429 INVITATION_BACKOFF`). Accepting within a second of the preview returned
   429; the browser boundary only forwarded 429 for evidence reads, so it answered `502 "The server could not
   confirm this operation"` for a request that certainly did not execute. Found by connected-lab `iter1`. Fix:
   forward 429 for `me/invitations/preview|accept` (`packages/browser-session/src/handler.mjs`), regression test
   in `invitation-proxy.test.mjs`. The lab now waits 1.3 s between preview and accept, as the backoff requires.
2. **`publicOriginRequest` could leave the configured origin (fixed, failed closed).** See `docs/SECURITY.md`.
3. Test-only: lab `iter2` waited on a toast that was still visible from the previous action; the helper now
   waits for the refreshed row and checks PostgreSQL state. The live-SQL helper listed revisions as an owner
   who had just been suspended; fixed to list as the acting user.

## Implemented vs deferred

Implemented (opt-in `NAVYIX_LIFECYCLE_ENABLED`, requires `NAVYIX_API_ENABLED`): member suspension,
reactivation and removal; usage visibility; owner-only bounded export; owner deletion request/cancel;
operator deletion script with dry run, confirmations and cooling-off; Members & data screen. Migration
`202611130008_customer_lifecycle`.

Already present and verified rather than re-implemented: invitations (now executed end to end), organization
discovery, project-access add/remove (`docs/PROJECT_TEAM.md`).

Deferred: billing/plans (needs commercial confirmation); automated email; erasure of one member's personal data
while the organization continues; restoring a removed member in the product; ownership transfer/promotion to
OWNER/ADMIN; organization owners managing projects they are not members of; export above 3.5 MB (operator
export); backup-retention enforcement (no backup system in this repository).

## NOT proven

- Production identity provider (Cognito profile), HTTPS public origin with `__Host-` cookies behind a proxy.
- Real invitation expiry over wall-clock time (simulated), real email delivery (none exists).
- The deletion script against a production-like, non-superuser RLS-exempt administrative role, large
  organizations, or backups; it ran only against the disposable lab database as `postgres`.
- Export near the 3 MB / 3.5 MB bounds (only small exports executed).
- Concurrency of simultaneous lifecycle changes beyond the organization row lock (no parallel stress test).
- Firefox/WebKit/mobile, accessibility audit of the new screen beyond the component checks, load, availability.
- Legal adequacy of the retention defaults (documented as operational defaults, not legal advice).

## Files changed

New: `apps/api/prisma/migrations/202611130008_customer_lifecycle/migration.sql`,
`apps/api/scripts/process-deletion-request.mjs`, `apps/web/app/workspace/members/page.tsx`,
`apps/web/workbench/members.{mjs,css}`, `packages/server/src/lifecycle{,-http}.mjs`,
`packages/browser-session/src/lifecycle-{client,route}.mjs`, tests `packages/server/test/lifecycle{,-http,-live}.test.mjs`,
`packages/browser-session/test/lifecycle.test.mjs`, `scripts/test/data-lifecycle.test.mjs`, `tests/members_browser.py`,
`docs/DATA_LIFECYCLE.md`, this file.

Modified: `apps/api/src/main.ts`, `apps/web/app/workspace/sections.ts`, `apps/web/workbench/screen.mjs`,
`packages/browser-session/src/{handler,runtime}.mjs`, `packages/server/src/index.{mjs,d.mts}`,
`scripts/lib/{connected-lab,integration-lab}.mjs`, `scripts/sync-workbench.mjs`, `tests/connected_lab_browser.py`,
tests `runtime.test.mjs`, `invitation-proxy.test.mjs`, `scripts/test/connected-lab.test.mjs`, docs
`SECURITY.md`, `INVITATIONS.md`, `PROJECT_TEAM.md`, `SERVER_WORKFLOW.md`, `CONNECTED_LAB.md`.
`apps/web/next-env.d.ts` is regenerated by Next and left unstaged.
