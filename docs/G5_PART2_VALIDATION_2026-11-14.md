# G5 part 2 validation record: signed CI evidence ingestion and artifact association (2026-11-14)

Environment: branch `main` at `8ad9d96` plus uncommitted changes. Nothing was committed, pushed, dispatched or
deployed. Windows 11, Node 24, pnpm 9.15.9, Python with Playwright, Docker Engine (local), `postgres:17-alpine`,
Keycloak 26.4.7, Chromium 149.

**G5 is NOT accepted.** Every CI delivery below came from the labelled **FAKE LAB SOURCE**. No real CI provider,
GitHub webhook or internet delivery was exercised. No delivery is independent evidence, by design. Readiness
cites matching deliveries with their provenance as non-independent evidence only.

## Re-verification after the security review fixes (final, same day)

These are the current results. They supersede the earlier table below, which is kept as history.

| Command | Result |
|---|---|
| `node scripts/test-workspace.mjs` | 80 files, **1232 tests: 1219 passed, 0 failed, 13 skipped** (13th skip: `ci-live.test.mjs` without a database) |
| `node --test packages/workflow/test/*.test.mjs` | 77 passed, 0 failed |
| `pnpm lint` / `pnpm typecheck` / `pnpm build` | exit 0 / exit 0 / exit 0 |
| `pnpm audit --prod` | No known vulnerabilities |
| `node scripts/integration-lab.mjs --run --full --report .navyix/g5p2-integration-20261114-r3.json` | run `491f7bb1…`, `requested-checks-passed`; strict live TAP **133/133**, 0 skipped; full gate passed; container removed |
| `node scripts/connected-lab.mjs --run --report .navyix/g5p2-connected-20261114-r3.json` (after `pnpm build`) | run `206b3460…`, `requested-checks-passed`, **50/50**; containers removed; the signing-key screenshot is blanked |
| `python tests/run_browser_matrix.py` | **39/39** (13 suites × 3 engines) |
| `python tests/accessibility_audit.py` | 212 scans, 55 screens: **0 violating rules** |

New live SQL subtests, all passing:
- Concurrent identical deliveries: one stored, the other is the documented duplicate. A concurrent same ID with a
  different body: one accepted, the other `DELIVERY_REPLAY`, two rows in total.
- `ingest.lookup` returns only builds and test cases (no requirement text).
- `ingest` refuses a `signedAt` 10 minutes old, a wrong digest, and a body whose text no longer matches the digest.
  It stores the size, digest and run ID derived from the body.
- Revocation:
  - readiness `ciEvidence.considered` drops to 0 and the status is no longer Ready;
  - deliveries stay listed with `registrationState: revoked`;
  - replaying the create key returns no signing key.

New unit tests:
- unverified junk charges nothing to the verified budget;
- the per-address unverified concurrency cap;
- a serialization-conflict retry ends as a duplicate;
- weak master keys are refused;
- commit binding;
- revoked sources are excluded from readiness;
- honesty flags and wording are identical for user imports and CI deliveries.

Before the passing r3 runs, one private-database run found that an edit had copied the key-replay check into the
lifecycle function as well. That broke the migration (`"reg" is not a known variable`). The copy was removed. One
screenshot from the earlier connected-lab run showed a signing key from a destroyed disposable lab. It was deleted;
no report contains a key.

## Executed evidence

| Command | Result |
|---|---|
| `node scripts/test-workspace.mjs` | 80 files, **1225 tests: 1212 passed, 0 failed, 13 skipped**. Baseline was 1196/1184/0/12. The new skip is `ci-live.test.mjs`, which needs a database. |
| `node --test packages/workflow/test/*.test.mjs` | 74 passed, 0 failed |
| `pnpm lint` | exit 0 (`--max-warnings=0`) |
| `pnpm typecheck` | exit 0 |
| `pnpm build` | exit 0; `/workspace/evidence` built |
| `pnpm audit --prod` | No known vulnerabilities; no dependency was added |
| `node scripts/integration-lab.mjs --run --full --report .navyix/g5p2-integration-20261114-r2.json` | run `f4634c1f…`, `requested-checks-passed`. Strict live TAP **131/131 passed, 0 skipped**, now including `ci-live.test.mjs`. Full build/typecheck/lint/regression gate passed. Container removed. |
| `node scripts/connected-lab.mjs --run --report .navyix/g5p2-connected-20261114-r2.json` | run `afbac6ac…`, `requested-checks-passed`: **50/50** (45 baseline + 5 new CI checks). Containers removed. |
| `python tests/run_browser_matrix.py` | **39/39** (13 suites × Chromium, Firefox, WebKit), including the new `ci_evidence_browser` |
| `python tests/accessibility_audit.py` | 212 scans, 55 screens, light and dark at 360 px and 1440 px: **0 violating rules**, no design-token contrast failures |
| `python tests/ci_evidence_browser.py --offline` | 27 checks passed, 0 page errors (offline component test with synthetic API) |

### Live SQL (`packages/server/test/ci-live.test.mjs`, real PostgreSQL, restricted runtime role)

All 8 subtests passed:

- Only an organization owner/admin who is also a project owner/admin can register. A viewer gets
  `ROLE_FORBIDDEN`; a foreign owner gets 404 under either organization.
- An exact replay of create returns the same result. The signing key is not stored and not in the audit row.
- A signed matching delivery is stored once with org, project, delivery ID, `fake-lab` source, `sha256:` digest,
  receive time and `signature_verified`. It writes one `ci.delivery.ingest` audit row with a NULL actor.
  - The same delivery ID with the same body returns a duplicate.
  - The same ID with a different body returns `DELIVERY_REPLAY`.
  - A stale timestamp returns `SIGNATURE_EXPIRED`.
  - An unmatched artifact is stored as `unmatched`.
- **Tenant isolation**:
  - Org A's registration used under org B's URL returns 401.
  - Org B's registration or key used for org A returns 401.
  - Org B cannot list A's deliveries or read a delivery (404).
  - The guarded function refuses a non-member.
  - A project viewer can read deliveries.
- **Immutability / least privilege**:
  - An UPDATE as the superuser is refused by the trigger.
  - The runtime role cannot SELECT, DELETE, TRUNCATE or INSERT on `navyix_ci.*`, and cannot `SET ROLE` to the
    executor.
  - The executor has no UPDATE or DELETE on deliveries.
  - RLS is forced.
- Readiness for a project viewer is `Ready`. It cites the delivery with `provenanceDetail` (`source: fake-lab`,
  `independent: false`, payload digest) and reports `ciEvidence {considered 1, cited 1, independent false}`.
  The other organization sees 0.
- The owner export contains 2 `ciDeliveries` and 1 `ciRegistrations`, with no nonce, fingerprint or key.
- Revocation stops ingestion immediately (401), and a second revoke is refused.
- The operator purge removed this organization's 2 deliveries and 1 registration and kept the other tenant's
  registration.

The updated `lifecycle-live`, `lifecycle-remainders-live` and `erasure-display-live` suites passed in the same
run. They cover usage and export with the new `ciDeliveries` key, and the new erasure receipt field.

### Connected lab (real Keycloak sign-in, real Nest API and Next production build, Chromium)

| Check | Observed |
|---|---|
| `ci-register-owner` | The owner registered a source on the evidence screen. The key was shown once. The stored row holds the SHA-256 fingerprint of the shown key and not the key. One audit row. |
| `ci-ingest-fake-source` | The fake source signed and posted to the API on loopback: accepted 202, duplicate 200, reused ID 409, bad signature 401, stale timestamp 401, payload naming a project 400. One stored row, one NULL-actor audit row. |
| `ci-ui-associated` | The delivery appears on the evidence screen. Its drawer shows BLD-001, the delivery ID, "FAKE LAB SOURCE" and "Not independent evidence". |
| `ci-readiness-cites` | Server readiness for `test:TST-001` is `Met`, citing `provenanceDetail.source=fake-lab`, `independent=false`, the delivery ID, digest and receive time. The workspace readiness view shows the "FAKE LAB SOURCE" reason. |
| `ci-foreign-denied` | Org B's signed-in owner got 404 for list deliveries, list registrations, register and revoke. Injection under org B's URL with A's key returned 401, with delivery counts unchanged. A superuser UPDATE was refused ("immutable"). |

## Runs that failed before the passing runs (not hidden)

- **Integration lab r1** (`.navyix/g5p2-integration-20261114-r1.json`): 12 live failures.
  - Cause 1: an ambiguous `payload` identifier in the new SQL (function parameter vs. column).
  - Cause 2: a JavaScript `String.replace` turned `$$` into `$` in one edit.
  - Fix: `#variable_conflict use_variable` and qualified column references, plus the dollar quoting restored.
  - The failures were reproduced and fixed against a private disposable PostgreSQL container, since removed.
- **Connected lab r1** (`.navyix/g5p2-connected-20261114-r1.json`): `member-erasure` failed because the journey
  expected the old erasure receipt without the new `ciRegistrations: 0` field. Later checks did not run.
  The expectation was updated.
- The first offline browser runs failed on harness issues: missing readiness fixture, no `crypto.randomUUID` on
  `about:blank`, an ambiguous locator, CSS not injected. A 360 px overflow found once CSS was injected was fixed
  in `evidence.css`.
- The first full accessibility audit found 64 violations, all in the new CI suite:
  - `label-content-name-mismatch`: an `aria-label` that did not contain the visible text.
  - `scrollable-region-focusable`: a drawer with no focusable content.
  - Both were fixed, and the final audit shows 0.
- No flaky behaviour was observed in the passing runs.

## NOT PROVEN

- Real CI providers (GitHub Actions or any other), GitHub webhooks, internet-facing delivery, TLS/proxy
  behaviour, and real CI payload formats.
- Independent evidence: no source is marked independent.
- Shared or distributed rate limits and quotas, multiple API instances, and throughput or load.
- Master-key rotation and secrets-manager storage.
- Saved assessment snapshots that include CI deliveries.
- Firefox/WebKit against the real stack: the connected lab is Chromium only; other engines ran only the offline
  suites.
