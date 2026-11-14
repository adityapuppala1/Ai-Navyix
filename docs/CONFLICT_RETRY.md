# Write-conflict retry in the connected workbench

## Before this change
`BrowserWorkspace.sendPending` (packages/browser-session/src/client.mjs) treated every `409` as final: it dropped the
pending save and showed the server message. A transient serialization conflict therefore lost the "retry same save"
path, even though the server says to retry with the original key.

## How the two conflicts are told apart
The server already returns different codes for workflow writes (packages/server/src/service.mjs). No server change
was needed.

| Server code | Cause | Client behaviour |
|---|---|---|
| `409 CONFLICT` | `isTransactionConflict` (SQLSTATE 40001/40P01/23505, Prisma P2034/P2002). The Serializable transaction was rolled back, so nothing was written. | **Transient.** Retried automatically with the same body and the same idempotency key. On the server, a retry re-checks access, replays a stored receipt if one exists, and re-checks `expectedRevision`. |
| `409 REVISION_CONFLICT` | Another change was committed first (`expectedRevision` no longer matches). | **Stale.** No automatic retry. The pending save is dropped and the user sees: "Someone else changed this project… Your change was NOT saved and nothing was overwritten. Reload…" |
| `409 IDEMPOTENCY_CONFLICT`, `PROJECT_LIMIT`, any other code | Not a concurrency race | Not retried (same as before). |

The rule is `classifyWriteFailure`, `writeRetryDelay` and `WRITE_RETRY` in `packages/workflow/src/workflow.mjs`.
The client only applies a policy it is given: `apps/web/workbench/connected.mjs` passes it, and other screens keep
their old behaviour.

## Policy
- At most 4 automatic retries after the first attempt. All attempts use the same key and the same frozen body.
- Before retry *n*, the client waits a jittered delay between ceiling/2 and ceiling, where ceiling = min(1600, 100·2^(n-1)) ms. That is at most 1.5 s in total.
- The wait can be aborted. "Stop retrying" (`cancelRetry`) keeps the pending save. Signing out or any other context change (`clear`) also aborts the wait and never sends the save under another session.
- While retrying, a `role="status"` message shows in the page and in the open form dialog: "Retrying the same save automatically (n of 4)".
- When retries run out, the client raises `409 CONFLICT_RETRY_EXHAUSTED`: "…Nothing was lost: retry the same save." The pending save stays, so "Retry same save" resends it with the original key.

## Executed evidence (2026-11-14, local)
- `node --test packages/workflow/test/write-retry.test.mjs packages/browser-session/test/conflict-retry.test.mjs`: tests cover classification, delay bounds, transient-then-success (one key), exhaustion (5 requests, pending kept, manual same-key retry succeeds), no retry on a stale revision, a transient conflict that turns stale, non-retried codes, no policy, abort, and a context change. All pass inside `node scripts/test-workspace.mjs` (1196 tests: 1184 pass, 0 fail, 12 skip).
- `python tests/connected_workflow.py --offline` (also run in all 3 engines by `tests/run_browser_matrix.py`, 36/36). Three checks pass:
  - Transient conflict twice, then success: one success message, 3 POSTs with one key, one stored record.
  - Retries exhausted: 5 POSTs with one key, a retryable error, nothing stored. A manual retry sends a 6th POST with the same key and stores exactly one record.
  - Stale revision: 1 POST, the user is told, no retry button, nothing overwritten, and the other user's change is visible after Refresh.

## Not proven
- Behaviour against the real API and PostgreSQL under real concurrent load. The browser checks use synthetic fixtures that return the server's codes, and the connected lab does not provoke conflicts.
- Whether 4 retries are always enough. The load baseline needed at most 5 attempts (= 1 + 4 retries), but that was measured once.
- Other connected screens (team, members, invitations, evidence, AI) do not auto-retry.
