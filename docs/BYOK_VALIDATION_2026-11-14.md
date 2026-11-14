# BYOK and AI usage: validation evidence, 2026-11-14

This page lists executed results only.

**No real provider was called.** Every provider response came from a labelled local mock HTTP server that reproduces that provider's documented shapes. No Ollama or LM Studio was running on this machine (both ports refused the connection), so there is no real local-runtime evidence either.

## Final run (on the final working tree, after the security-review fixes)

| Command | Result |
|---|---|
| `node scripts/test-workspace.mjs` | 1268 declared tests: 1254 pass, 0 fail, 14 skip. Baseline was 1232 / 1219 / 0 / 13. The extra skip is `byok-live.test.mjs` without a database; it runs in the integration lab. |
| `pnpm lint` | exit 0 |
| `pnpm typecheck` | exit 0 |
| `pnpm build` | exit 0. Routes `/workspace/assistant/providers` and `/workspace/assistant/usage` are built. |
| `pnpm audit --prod` | No known vulnerabilities. `simple-icons@16.36.0` is a devDependency added with `CI=1 pnpm add -D -w`. |
| `node scripts/ai-eval.mjs` | 23 / 23 pass (fake provider) |
| `python tests/run_browser_matrix.py` | 15 suites × 3 engines, all pass (45/45). Baseline was 39/39 on 13 suites. New suites: `ai_providers_browser` and `ai_usage_browser`, both `--offline`. |
| `python tests/accessibility_audit.py` | Violating rules: none. Design-token contrast failures: none. The audit includes both new suites and both new pages (feature off). |
| `node scripts/integration-lab.mjs --run --full --report .navyix/byok-lab-full-3.json` | requested-checks-passed. Live tests: 147 / 147 pass. Full build gate passed. |
| `node scripts/connected-lab.mjs --run --report .navyix/byok-connected-final-3.json` | requested-checks-passed. Journey 56 / 56. Baseline was 50 / 50; there are 6 new BYOK checks. |

## Re-review hardening (migration 202611140014_byok_hardening), executed on the final working tree

Five low-severity items from the independent security re-review of commit 4be926e. Still **no real provider was called**; every provider below is a MOCK.

| Command | Result |
|---|---|
| `node scripts/test-workspace.mjs` | 1277 declared tests: 1263 pass, 0 fail, 14 skip (before: 1268 / 1254 / 0 / 14). The 9 new tests are in `packages/server/test/ai-byok-rereview.test.mjs`. |
| `pnpm lint` / `pnpm typecheck` / `pnpm build` | exit 0 / exit 0 / exit 0 |
| `node scripts/ai-eval.mjs` | 23 / 23 pass (fake provider) |
| `node scripts/integration-lab.mjs --run --full --report .navyix/byok-hardening-lab.json` | requested-checks-passed. Live tests 148 pass, 0 fail, 0 skipped (one new `byok-live` subtest). Migrations including 202611140014 applied to a disposable PostgreSQL 17. |
| `node scripts/connected-lab.mjs --run --report .navyix/byok-hardening-connected.json` | requested-checks-passed. Journey 56 passed, 0 failed, 0 not run. |

What is now proven, and how:

- **One usage row per run, bound to the approval (live + static).** A second usage row for the same run is refused (`CONFLICT`); a run row naming another model or another credential is refused (404); exactly one row remains. A hard delete of a credential that usage rows reference is refused by `usage_credential_fk` (RESTRICT). The SQL text of the model/provider binding on `credential.secret` is checked statically; the live run path (contributor run, connected-lab run) passes with it. A pending run asking for a different model was **not** exercised live.
- **valuesClamped in exports (unit + live).** Server CSV and browser CSV have the column (unit/static); the organization JSON export's `aiUsage` rows carry it and include a clamped row (live).
- **HKDF key separation (unit).** Sealing and idempotency HMAC use two HKDF-SHA256 subkeys. New envelopes are `v2.`-prefixed; a v1 record built exactly as commit 4be926e wrote it still decrypts. The envelope is versioned; v1 is read but never written.
- **Connection-test deadline (unit, MOCK).** A hanging DNS resolver and a hanging secret fetch each end in `504 TIMEOUT` within the deadline, with no usage row.
- **3fff::/20 and completion_failed (unit + live).** `3fff::/20` is refused, neighbours are not. A failing `run.complete` after a MOCK call writes a usage row with outcome `completion_failed` (unit); the column check accepts that outcome (live).

## Live PostgreSQL (`packages/server/test/byok-live.test.mjs`, in the integration lab)

What passed:

- **Migration.** 202611140013 applies to a disposable PostgreSQL 17.
- **Who manages keys.** Owners and admins manage keys. Viewers and contributors get `ROLE_FORBIDDEN`. Another organization gets 404, and its own list is empty.
- **Key columns.** The runtime role is refused `SELECT` on `navyix_byok.credential` and on `navyix_byok.usage`. The stored ciphertext contains neither the key nor its tail. Audit rows contain neither the key nor the ciphertext.
- **Test connection.** It reaches the allowlisted MOCK Ollama and writes a usage row. A metadata address is refused (`ENDPOINT_REFUSED`).
- **Approvals.** They are owner-only, even for an admin with project access. A provider/credential mismatch gets `CREDENTIAL_UNAVAILABLE`.
- **Contributor run.** The MOCK receives exactly one call. The usage row has 812/41 tokens, HTTP 200, finish reason `stop`, cost 0 (local) and the credential id. Viewers and other organizations cannot list usage.
- **Usage rows are immutable.**
  - UPDATE raises "immutable", even as the admin.
  - Neither the runtime role nor the executor holds UPDATE or DELETE.
  - An organization price of 4/20 USD gives an estimated cost of 6 USD for 1M input and 100k output tokens.
- **Blocking the next run.**
  - Disabling the credential blocks the next run; enabling it restores runs.
  - Revoking the approval blocks the next run.
  - Deleting a credential leaves `key_ciphertext` and `key_hint` NULL.
- **Export.** It contains `aiCredentials` (3), `aiUsage` (5 or more) and `aiPrices` (1), with no key, ciphertext, nonce, tag or hint.
- **Purge.** The operator purge deletes the organization's BYOK rows and keeps the other tenant's credential.
- **Erasure receipt.** `lifecycle-remainders-live` now expects `aiCredentials` and `aiUsageRows` in the receipt, and passes.

## Security-review fixes: executed evidence

- **Usage rows are never silently lost (live).**
  - Project access removed while the MOCK provider call is in flight: the run is `revoked`, and the usage row is still written (outcome `revoked`, 812 tokens, HTTP 200).
  - A MOCK response of 9e15 / 5e12 tokens: the row is written with 2147483647 / 2147483647 and `values_clamped = true`. The next run is refused as `BUDGET_EXCEEDED`, with no overflow.
  - Unit tests: a failing usage write is logged once as `{code:'AI_USAGE_WRITE_FAILED', runId, orgId, cause}` with no error text. A failing `run.complete` still writes the usage row before the error surfaces.
- **Streaming failure (unit, MOCK).** A connection drop mid-body becomes `PROVIDER_UNAVAILABLE` with status 200 and latency. An abort becomes a classified error. Test connection returns `ok:false` and writes a failed usage row.
- **`credential.secret` enforced in SQL (live).** All of the following are refused:
  - a viewer;
  - a contributor without a run id, with a completed run, or with an unknown run;
  - a non-admin on the test path;
  - another organization.

  The run path still works.
- **Address checks (unit).** Every listed form is refused: `::127.0.0.1`, NAT64, 6to4, Teredo, the documentation ranges and 192.0.0/24. Public IPv4 and IPv6 addresses are allowed.
- **CSV and identifiers (unit + browser).** a carriage return is quoted on the server and in the browser. Control characters are stripped from the request id and finish reason before storage.
- **Idempotency (live + unit).**
  - A retried rotate with the same Idempotency-Key replays the same result.
  - A rotate or create reusing the key with a different secret returns `CONFLICT`, and only one credential is created.
  - No secret appears in receipts.
  - The digest is keyed by the master key (since 202611140014: by an HKDF subkey of it, separate from the sealing key).
- **Run timeout (unit).** A credential load that is slower than the run timeout fails the run with `TIMEOUT`, no provider call and no usage row.
- **Rate limit (unit).** The per-credential and per-organization limits return 429 and reset after the window. The limit is per process.
- **Migration and lab.** The duplicated REVOKE/GRANT lines are removed. The lab's MOCK provider token is generated per run and is in the redaction list (`secretsOf`, unit-tested).
- **UI.** `assistant.css` now uses `--k-accent`, a defined kit token, instead of the undefined `--k-brand`.

## Connected lab: real sign-in, real API and web, disposable PostgreSQL and Keycloak

The six new checks all passed. The provider was a MOCK LM Studio on loopback, allowed through `NAVYIX_AI_LOCAL_ENDPOINTS`, and it rejects any request without the saved token.

1. `byok-owner-saves-key-and-tests`: the owner adds an LM Studio key in the UI and tests the connection (HTTP 200, usage row `200/succeeded`), then picks a model. Only ciphertext is stored; the hint is masked to the last 4 characters; the key is never returned.
2. `byok-owner-approval-binds-credential`: the owner approves the key and exact model on AI drafts, and `credential_id` is stored.
3. `byok-contributor-run`: the contributor's run makes exactly one MOCK call with the correct bearer token and model, and the run is completed.
4. `byok-owner-sees-usage`: the AI usage screen shows the row. In the database: 812 in, 41 out, HTTP 200, a latency value, cost 0 USD, request id `resp_mock_lab`.
5. `byok-viewer-denied`: a viewer gets 403 `ROLE_FORBIDDEN` for credentials, usage, prices and create, and the UI shows "Owners and admins only".
6. `byok-foreign-denied`: the Org B owner gets 404 for Org A credentials, usage and connection test, and Org B's own usage is empty.

## Unit tests (mocks)

`ai-byok.test.mjs` passes 22/22. It checks:

- the exact outbound request (URL, headers, body) and documented parsing for all 14 adapters;
- that error mapping never leaks the key;
- model mismatch, missing approval, the 1 MB cap and abort;
- model lists and context windows (including the HF per-provider `context_length`);
- weak and missing master keys;
- AES-GCM nonce uniqueness, organization/credential binding and wrong-key refusal;
- SSRF refusals;
- cost, p95 and CSV.

`ai-byok-service.test.mjs` passes 6/6. It checks:

- the service never passes plaintext to the repository;
- the BYOK run path makes one call and writes usage rows for success and for a 401 failure; a deleted credential sends nothing and writes no row;
- DNS rebinding: the request reaches the pinned address for an unresolvable hostname, and a private answer is refused;
- the pinned client sends `Content-Length`, not chunked encoding;
- the static shape of the migration.

`scripts/test/data-lifecycle.test.mjs` checks the purge order and the erasure receipt.

## Not executed or not proven

- Any real hosted provider: Anthropic, OpenAI, Gemini, Azure, Mistral, Groq, Cohere, xAI, DeepSeek, OpenRouter and Hugging Face.
- Real Ollama, LM Studio or TGI.
- Real prices and billing. Costs are estimates.
- These response fields are unverified in the official references: OpenAI Responses `usage` names, Mistral `usage`, `finish_reason` and error shape, and Hugging Face router chat `usage`. Those adapters accept both likely names.
- Amazon Bedrock is not built.
- Master-key re-encryption tooling is not built.
- DNS pinning is tested on loopback only, not against a live rebinding DNS server.
