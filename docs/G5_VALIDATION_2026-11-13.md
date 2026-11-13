# G5 part 1 validation record — approved-source AI drafts (2026-11-13)

Branch `main` at `02c1dd2` plus uncommitted changes (nothing committed, pushed or dispatched). Windows 11,
Node 24, pnpm 9.15.9, Python + Playwright/Chromium, Docker Engine 29, `postgres:17-alpine`, Keycloak 26.4.

**G5 is NOT accepted.** Its exit evidence requires evaluated *real* AI drafts with documented limitations;
every AI result below comes from the deterministic **fake adapter**. No real provider was called and no key
exists in this environment. Part 2 (CI evidence ingestion/reconciliation, artifact/environment association)
is not started.

## Executed evidence

| Command | Result |
|---|---|
| `node scripts/test-workspace.mjs` | 68 files, **1140 tests: 1130 passed, 0 failed, 10 skipped** (baseline 1118/1109/0/9; +22 tests; the 10th skip is `ai-live.test.mjs` without a database) |
| `node --test packages/workflow/test/*.test.mjs` | 65 passed, 0 failed |
| `pnpm lint` | exit 0 (`--max-warnings=0`) |
| `pnpm typecheck` | exit 0 |
| `pnpm build` | exit 0; route `/workspace/assistant` built |
| `pnpm audit --prod` | No known vulnerabilities (no dependency added) |
| `node scripts/integration-lab.mjs --run --full --report .navyix/g5-integration-full-2026-11-13.json` | run `93b3f580…`, `requested-checks-passed`; strict live TAP **105/105 passed, 0 skipped** (now includes `ai-live.test.mjs`); full build/typecheck/lint/regression gate passed |
| `node scripts/connected-lab.mjs --run --report .navyix/g5-connected-lab-iter1.json` | run `41d13889…`, `requested-checks-passed`: **41/41** (36 baseline + 5 G5); containers removed |
| `node scripts/ai-eval.mjs --report .navyix/g5-ai-eval-fake-2026-11-13.json` | eval `2026-11-13.1`, fake adapter: **23 cases, 23 passed, 0 failed, 0 skipped** |
| `python tests/assistant_browser.py --artifacts .navyix/g5-assistant-component` | **28 checks passed**, 0 page errors (offline component, synthetic data) |

Live SQL (`ai-live.test.mjs`, 10 subtests, real PostgreSQL function as the restricted runtime role): owner-only
approvals; viewer/contributor/foreign refused; source selection limited to the approved project; stored
references contain no source text; explanation restates saved status; viewer read-only; single audited
decisions without workflow changes; cross-project/cross-organization requests refused before any provider call;
model mismatch refused; mid-run revocation discards the draft and next run refused; budget counted from stored
runs, per organization; runtime role cannot read `navyix_ai` tables or `SET ROLE` the executor; operator purge
removes AI rows and keeps the other tenant.

Connected lab G5 checks (real Keycloak sign-in, real Nest API + Next production build): `ai-approval-owner`,
`ai-viewer-denied`, `ai-contributor-run`, `ai-revoke-blocks`, `ai-foreign-denied` — all passed.

## Bugs found during this work
- First function draft used `SELECT … FOR SHARE` on `User`/`Membership`/`ProjectMembership`; the executor has no
  UPDATE there, so every call failed with 42501 (seen as 404). Removed the locks (callers run SERIALIZABLE).
  Report `.navyix/g5-integration-iter1.json` (failed) is kept unmodified.
- `run.complete` initially re-sent `projectId`, which turned a mid-run loss of project access into a 404 that
  left the run pending; completion now re-checks access itself and records `revoked`.
- Purge script and orphan-user cleanup would have failed on the new foreign keys; `navyix_ai` tables added.

## Not tested / not proven
- Any real model: draft quality, gap recall/precision, explanation accuracy, real injection resistance,
  refusals, latency, token accuracy, cost. The Anthropic adapter is tested only against mocked HTTP.
- Provider region/retention enforcement (recorded only).
- Quality cases are 3 synthetic examples; the eval runner uses an in-memory model of the SQL contract.
- Asynchronous/long runs, multi-instance budgets under load, production identity provider, other browsers.
- Owner confirmation of the delegate decisions in `DECISIONS.md`.
