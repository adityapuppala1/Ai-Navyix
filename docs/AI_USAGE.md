# AI usage analytics

Status: built behind `NAVYIX_AI_ENABLED`, which is off by default. The page lives at `/workspace/assistant/usage`, and only organization owners and admins can open it. Executed evidence is in `docs/BYOK_VALIDATION_2026-11-14.md`.

## One record per provider call

The API writes one row to `navyix_byok.usage` for every provider call, whether it succeeds or fails. This covers:

- runs with an organization key;
- runs with the environment provider, including `fake-lab`;
- connection tests.

Each row holds:

- when, and which organization, project, user and purpose;
- provider, model and credential id;
- input and output tokens (the total is computed);
- context window, and the share of it used;
- estimated cost and its currency;
- latency (time taken), HTTP status code, the provider's request or response id and the finish reason;
- outcome (`succeeded`, `failed`, `rejected`, `revoked`, or `completion_failed` when the provider was called but the run result could not be saved), error code and sanitised error message;
- `valuesClamped`, true when a provider-reported value was clamped (see below);
- run id, which links to the stored draft.

A call that never reached a provider writes no usage row. That covers a disabled credential, a refused endpoint, a refused approval and an exhausted budget.

- **Exactly one row per run, bound to the approval (migration 202611140014).** A unique constraint (`usage_one_per_run`) allows one row per run; a second write is refused as `CONFLICT`. A run's row must name the run's approved provider, model and credential, or it is refused. Rows reference their run and credential by foreign key with `ON DELETE RESTRICT`: deleting a credential in the product is a soft delete (key erased, row kept), so usage history always keeps its credential; only the operator purge hard-deletes, and it removes usage rows first.
- **A run's usage write is authorised by the run.** The run row must belong to this actor, organization and project. It does not depend on live project or organization access, so a call made just before access was removed is still recorded (live-tested: such a row has outcome `revoked`). Connection-test rows stay owner/admin only.
- **Clamping.** Provider-reported tokens, context window and latency are clamped to the column ranges, and the estimated cost to 999,999,999,999. Any clamp sets `values_clamped = true` on the row, so a row is never lost to an overflow.
  - Clamped counts still count against the daily budget, using bigint sums.
  - The budget sums in `navyix_ai.execute` and the total in `usage.list` were widened to bigint for this; a clamped row previously overflowed them.
- **Write failures are logged.** If a usage write still fails after a real call, the API logs `AI_USAGE_WRITE_FAILED` with the run id.
- **Provider identifiers are cleaned.** Control characters are stripped from `providerRequestId`, `finishReason` and error text before storage.

Rows are immutable:

- a trigger refuses UPDATE for every role;
- no application role holds UPDATE or DELETE;
- only the operator's organization purge removes rows.

## What "API response" means here

The row stores **response metadata only**. Raw request and response bodies contain organization content, so they are not stored. The draft itself is already stored on the run, and the details drawer links to it (`/workspace/assistant#run=<project>/<run>`).

## Cost

The database computes the estimated cost when it writes the row:

1. **Organization price first.** Owners and admins can edit prices in `navyix_byok.price`. Each entry records a source and a "last updated" date, and every edit is audited.
2. **Otherwise the catalogue seed price.** This exists only where the official pricing page showed a price on 2026-11-14, and the URL is cited in `ai-catalogue.mjs`.
3. **Local runtimes and the fake provider cost 0.**
4. **Otherwise "not priced".** The cost is left empty and never guessed.

A price edit applies to calls recorded from then on. All costs are labelled as estimates.

## Access

- Only OWNER and ADMIN can list usage and prices. This is enforced in `navyix_byok.execute` with SQLSTATE NXB01. Every row is scoped to the organization, and RLS is forced on the table.
- Viewers and members can cause usage rows to be written through their own authorised runs, but cannot read them.

## The screen

The page uses the native UI kit and shows:

- summary cards: calls, tokens in and out, estimated cost (with the count of unpriced calls), average and p95 time taken, and error rate;
- inline SVG daily charts for calls and input tokens;
- breakdowns by provider (with logos) and by model;
- filters: a date range using the kit calendar, provider, model, project, user and status;
- a calls table with search, sort and pagination;
- a details drawer for each call;
- CSV export, built in the browser from the shown rows, with a `valuesClamped` column (the server CSV and the organization JSON export carry it too). Spreadsheet formula cells are neutralised, and fields containing a carriage return, a line feed, a double quote or a comma are quoted;
- the price table editor.

## Organization lifecycle

- **Export.** The organization export includes:
  - `aiCredentials`: metadata only, with no ciphertext, nonce, tag or hint;
  - `aiPrices`;
  - `aiUsage`, a paged section.
- **Usage page counts.** The organization usage view counts AI provider keys and AI usage records.
- **Purge.** The organization deletion script purges usage, request, price and credential rows. Credentials are purged after approvals, because approvals reference them.
- **Member erasure.** These tables keep only user ids, and screens show the erasure pseudonym through `navyix_lifecycle.member_email`. The erasure receipt counts `aiCredentials` and `aiUsageRows` and never rewrites them.
