# Approved-source AI drafts (G5 part 1)

Status: implemented and validated **with a deterministic fake adapter only**. No real provider was called.
G5 is **not accepted**: its exit evidence requires evaluated real AI drafts (see "Not proven").

## What it does

Two workflows, both producing **drafts for a human**:

1. **Requirement gap review** for one project: unreviewed requirements, missing current designs or test
   definitions, unmeasurable acceptance, missing requirements, inconsistencies.
2. **Explanation of a saved readiness assessment** (`ASM-nnn` snapshot): why it has its status, which criteria
   are open. The draft must restate the saved status exactly; a different status rejects the run.

Nothing is applied automatically. A draft never changes workflow records, readiness, membership, project
access, merges or deployments. People record a decision per item (accepted / edited / rejected); that decision
is stored and audited and does nothing else. Accepting or editing a gap suggestion that carries a proposed
requirement prefills a "new requirement" form on the AI drafts screen; the person saves it through the
ordinary `requirement.add` workflow command with their own role and the current project revision.

## Architecture

| Layer | File | Responsibility |
|---|---|---|
| Migration | `apps/api/prisma/migrations/202611130009_ai_assist` | `navyix_ai` schema (approval, run, decision, request receipts), forced RLS, NOLOGIN `navyix_ai_executor`, SECURITY DEFINER `navyix_ai.execute` (same pattern as G4 lifecycle) |
| Guardrails | `packages/server/src/ai-guardrails.mjs` | fixed system instructions, delimited untrusted data, bounds, output schemas, output/citation validation |
| Providers | `packages/server/src/ai-providers.mjs` | `aiConfig`, `FakeProvider`, `AnthropicProvider` (fetch, documented Messages API contract) |
| Service | `packages/server/src/ai-assist.mjs` | input shape, prepare → context → provider (timeout) → validate → complete; `PrismaAiRepository` |
| HTTP | `packages/server/src/ai-http.mjs` | `/v1/orgs/:org/ai/...` routes (8 KB bodies), mounted in `apps/api/src/main.ts` |
| Browser boundary | `packages/browser-session/src/ai-route.mjs`, `ai-client.mjs` | fixed allowlist; session/CSRF/request-ID as all writes; 429 forwarded for AI |
| UI | `apps/web/workbench/assistant.mjs` (+css), `/workspace/assistant` | approvals, run, drafts, citations, decisions, budget, disabled/fake states |

Routes: `GET status`, `GET|POST approvals`, `POST approvals/:id/revoke`, `GET|POST projects/:p/runs`,
`GET projects/:p/runs/:r`, `POST projects/:p/runs/:r/decisions`.

Run flow: `run.prepare` (one SERIALIZABLE transaction) re-reads identity and project membership from the
database, checks the approval (active, this project, this purpose, required source type, same provider and
model as the server) **before reading any record**, selects only the approved source types of that project,
enforces item/size caps, reserves the budget under a per-organization advisory lock and inserts a `pending`
run storing only record IDs and revisions. The provider is then called outside the transaction with a timeout.
`run.complete` re-checks the approval and the caller's project access: if either ended during the call, the
draft is discarded (`status=revoked`). Every completion is audited (`ai.run.complete`).

## Guardrails

- **Authority**: owners (organization role from the database) create/revoke approvals. Project
  OWNER/ADMIN/CONTRIBUTOR/REVIEWER may run and decide; VIEWER may read runs only. Other organizations get 404.
- **Approval** names project, purposes, source types, provider, model, region and provider retention policy;
  the adapter refuses to run without all of them. Revocation applies to the next request and to in-flight runs.
- **Bounds**: ≤50 requirements, ≤50 designs, ≤100 tests, ≤200 criteria, ≤8,000 chars per field, ≤60,000 bytes
  of source JSON, prompt ≤80,000 chars, note ≤500 chars, request body ≤8 KB, output ≤60,000 chars. Exceeding a
  bound is refused (`INPUT_TOO_LARGE` / `SOURCE_TOO_LARGE`), never silently truncated.
- **Budgets** per organization over a rolling 24 h, counted from stored runs (including failed/revoked):
  requests and estimated tokens (`ceil(chars/3) + 1500 + max output`, or the provider's reported usage when
  larger). Exhausted budget → 429, nothing sent.
- **Idempotency**: the request ID is bound to a request hash; replay returns the stored run, a different body
  with the same ID is a conflict, a still-pending run is reported as pending.
- **Prompt injection**: instructions are fixed server-side; record text is JSON-encoded (with `<`, `>`, `&`
  escaped) inside `<record>` tags declared untrusted; the browser can send only purpose, approval, assessment ID
  and a ≤500-char note (also delimited as untrusted). Any other field is refused.
- **Output validation**: strict JSON schema shape; every item must cite ≥1 `recordId`+`revision` that was
  actually sent (and, for explanations, an existing criterion key). Uncited/unknown/stale citations are removed
  and flagged; a malformed, truncated, oversized or status-changing draft, or one with no valid item, is
  `rejected`. Server-assigned item IDs; stored drafts carry `draft: true, executedEvidence: false, appliesChanges: false`.
- **Storage/retention**: runs keep IDs+revisions, a SHA-256 of the context, the validated draft and token
  counts — not copies of source text. The operator deletion purge removes all `navyix_ai` rows of the organization.

## Configuration (all off by default)

| Variable | Default | Notes |
|---|---|---|
| `NAVYIX_AI_ENABLED` | unset (off) | `true` requires `NAVYIX_API_ENABLED=true`; web shows `/workspace/assistant` only when `NAVYIX_BROWSER_ENABLED=true` too |
| `NAVYIX_AI_PROVIDER` | `anthropic` | `fake-lab` selects the fake adapter; refused when `NODE_ENV=production` |
| `ANTHROPIC_API_KEY` | — | required for `anthropic`; startup fails closed without it; never logged or serialised |
| `NAVYIX_AI_MODEL` | `claude-opus-5-5` | must be a `claude-…` id; approvals bind the exact model |
| `NAVYIX_AI_DAILY_REQUESTS` / `NAVYIX_AI_DAILY_TOKENS` | 50 / 200000 | per organization, rolling 24 h |
| `NAVYIX_AI_MAX_OUTPUT_TOKENS` | 4000 | 256–16000 |
| `NAVYIX_AI_TIMEOUT_MS` | 12000 | 1000–13000 (browser boundary waits 15 s) |

Regions: `anthropic` accepts `us` (sends `inference_geo: "us"`) and `global`; the fake adapter `local`.

## Enabling a real provider later (owner)

1. Confirm the provider, model, region and retention terms in your agreement (pending decisions in `DECISIONS.md`).
2. Store the key in the API runtime's secret store (never in git). Set `NAVYIX_AI_ENABLED=true`,
   `NAVYIX_AI_PROVIDER=anthropic`, optionally `NAVYIX_AI_MODEL` and limits. Restart the API.
3. Run the evaluation against the real adapter on synthetic data and keep the report:
   `NAVYIX_AI_ENABLED=true NAVYIX_API_ENABLED=true ANTHROPIC_API_KEY=… node scripts/ai-eval.mjs --provider anthropic --report .navyix/<new>.json`
   (spends money; `fakeOnly` cases are skipped).
4. Have humans review a sample of real drafts and record the findings before any customer use.

Adapter choices: one attempt, no automatic retries, and **no server-side model fallback** (a fallback model
would differ from the approved model); a refusal or model mismatch fails the run. Effort `medium`, structured
output via `output_config.format` (`json_schema`). These follow the Claude API skill's documented contract but
were exercised only against mocked HTTP responses.

## Evaluation

`packages/server/test/ai-eval/cases.json` (version `2026-11-13.1`, synthetic): 3 quality cases (expected
gaps, explanation, approval-restricted sources) and 20 adversarial/access/bounds cases (injection text in a
requirement, simulated injection-obeying output, status override, cross-project and cross-organization
requests and citations, revoked approval, over budget, oversized input/field/output, malformed/uncited/
unknown-ID/stale-revision/invented-criterion output, timeout, viewer, free-form prompt).
Runner: `node scripts/ai-eval.mjs [--provider fake|anthropic] [--report PATH]`; also `ai-eval.test.mjs`.
**Fake-adapter results prove the guardrails, not model quality.** The in-memory repository used by the runner
models the SQL contract; the real SQL is checked separately by `ai-live.test.mjs`.

## Not proven

- Real provider behaviour: draft quality, recall/precision of gaps, explanation accuracy, injection resistance
  of a real model, refusals, latency vs. the 12 s timeout, token accuracy, cost.
- Provider-side region and retention enforcement (recorded only; not verifiable here).
- Quality cases are three synthetic examples, not a representative evaluation.
- Long-running/asynchronous runs (synchronous only; a run that outlives the browser's 15 s window stays
  `pending` and counts against the budget).
- Production identity provider, multi-instance budget behaviour under load.

Deferred (G5 part 2 and beyond): durable CI evidence ingestion/reconciliation, artifact/environment
association, real provider calls, any autonomous action.

## Bring your own key and usage (2026-11-14)
Organization owners and admins can add their own provider keys on **AI providers** (`/workspace/assistant/providers`). Only owners can approve a key's use on AI drafts: the approval names the key and one exact model. The guardrails above all still apply:
- an owner approval is required;
- source access is checked before any context is built;
- the input limits and daily budgets apply;
- prompt-injection hardening applies;
- drafts are never applied automatically.

Every provider call writes a metadata-only usage row. Owners and admins see these rows on **AI usage** (`/workspace/assistant/usage`). Details: `docs/AI_PROVIDERS.md` and `docs/AI_USAGE.md`. Executed evidence: `docs/BYOK_VALIDATION_2026-11-14.md`. No real provider has been called; all adapters were tested against local mock servers.
