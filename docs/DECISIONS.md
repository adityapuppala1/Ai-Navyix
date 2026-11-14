# Locked decisions — 2026-11-11
- Brand: Navyix. Repository: adityapuppala1/Ai-Navyix.
- Existing branch `main` only until user requests a branch.
- CI is `workflow_dispatch` only; no automatic CI or CD from pushes.
- Multi-tenant SaaS; AI processes only customer-approved code/docs under purpose-scoped grants.
- Team 3–5 engineers; first release is an invitation-only pilot.
- Readiness policy is deterministic and version-bound; AI cannot override gates.
- The UI currently presents DEMO data. Backend exposes only health routes. No real auth/integrations are implemented.

# G5 part 1 decisions — 2026-11-13 (made by the owner's delegate; PENDING OWNER CONFIRMATION)
- Provider: Anthropic Claude behind a narrow adapter interface (`packages/server/src/ai-providers.mjs`); model from `NAVYIX_AI_MODEL`, default `claude-opus-5-5`; structured JSON output validated locally. Dependency-free fetch adapter (no SDK dependency added).
- Enabled only when `NAVYIX_AI_ENABLED=true` AND `NAVYIX_API_ENABLED=true` AND a provider key is present; misconfiguration fails at startup. Default off.
- Deterministic fake adapter (`NAVYIX_AI_PROVIDER=fake-lab`) for tests and labs only; labelled fake in every draft and in the UI; refused when `NODE_ENV=production`.
- Region and provider retention policy are recorded on each owner approval; the adapter refuses to run without an approval naming provider, model, region and retention.
- No server-side model fallback or automatic retry: an approval binds one exact model.
- Viewers can read drafts but cannot run or decide; only organization owners approve sources.
- Drafts are never applied; accepting a suggestion only prefills a form saved through the normal workflow command.

# G5 part 2 decisions — 2026-11-14 (assumed by the implementing agent; PENDING OWNER CONFIRMATION)
- Signed CI evidence is opt-in behind `NAVYIX_CI_EVIDENCE_ENABLED` (default off; requires `NAVYIX_API_ENABLED=true`). Details: `docs/CI_EVIDENCE.md`.
- Only a labelled local fake source (`NAVYIX_CI_SOURCE=fake-lab`, "FAKE LAB SOURCE") exists. It is refused when `NODE_ENV=production` and is never independent evidence. Real providers (GitHub Actions etc.) need a separate decision, implementation and validation.
- Ingestion is a push endpoint authenticated by HMAC-SHA256 with a per-registration key. The key is derived from a server master key (`NAVYIX_CI_SIGNING_KEY`) plus a stored nonce; only a SHA-256 fingerprint is stored (no encrypted-secret column). Rotating the master key invalidates every registration; owners re-register.
- Replay window ±300 s; delivery ID unique per registration (same digest = idempotent duplicate, different digest = 409); payload limit 256 KiB; pilot cap 1000 stored deliveries per project; at most 5 active registrations per project.
- Rate limits are in-memory per API process (60 per registration per minute, 600 per minute in total, 8 concurrent). Shared or distributed quotas are deferred until before scaling, as G5 requires.
- Only organization OWNER/ADMIN who are also project OWNER/ADMIN can register or revoke sources. Every project member can read deliveries.
- Readiness re-associates stored deliveries with the current project at read time (exact build, artifact digest, environment, optional commit, test-case revision). Unmatched deliveries are stored, shown and never cited. The latest `executedAt` across manual and CI runs decides.
- Saved assessment snapshots (`assessment.create`) do not yet include CI deliveries; only the live readiness view cites them.
- Deliveries are immutable: no UPDATE, DELETE or TRUNCATE for application roles, and an UPDATE trigger for every role. Only the operator organization purge removes them. Member erasure counts but never rewrites CI registrations, which show the erasure pseudonym.
- The evidence screen's navigation label changed from "GitHub evidence" to "Build & test evidence". The page appears when the GitHub flag or the CI flag is on.
- After security review (same day): unverified ingestion traffic has its own budget keyed by socket address (120/min per address, 1200/min total, 16 concurrent, 4 per address); the verified budget is charged only after the signature check. Forwarded headers are not trusted, so behind a proxy all senders share one address budget.
- The signing key is re-shown on an exact replay only within 15 minutes and only while the source is active.
- Revoked sources no longer count for readiness; their deliveries stay visible as "Source revoked". A build with a recorded commit requires the delivery to name it.
- Every Met test criterion and Ready result that rests on non-independent evidence (all imports and CI deliveries today) carries `independentlyVerified: false` and a "Not independently verified" notice in the API and UI. CI deliveries are treated exactly like user imports, never more favourably.
- Master keys with fewer than 20 distinct characters or bytes are refused at startup.

# AI BYOK and usage decisions — 2026-11-14 (assumed by the implementing agent; PENDING OWNER CONFIRMATION)
- BYOK adapters use native `fetch`, one per provider, written to each provider's own documented API (docs/AI_PROVIDERS.md). No provider SDK is added.
- OpenAI and xAI use the Responses API (their docs recommend it). Azure uses the v1 API by default; a dated `api-version` is optional.
- Provider keys are sealed with AES-256-GCM under `NAVYIX_AI_KEY_ENCRYPTION_KEY`, with the organization and credential bound as associated data. Rotating that master key makes every stored key unreadable; owners must re-enter their keys (re-encryption tooling is not built).
- "Delete credential" erases the ciphertext and keeps the row as an audit anchor.
- Usage rows store response metadata only, never raw request or response bodies.
- Usage, prices and credentials are visible to organization OWNER/ADMIN only.
- Seeded prices are only those shown on official pricing pages on 2026-11-14. DeepSeek uses its peak price. Gemini uses the <=200k-token tier. Anthropic Haiku 5.5 ("From $0.10") is left unpriced.
- Local runtimes (Ollama, LM Studio, TGI) are off unless the operator lists exact origins in `NAVYIX_AI_LOCAL_ENDPOINTS`.
- Amazon Bedrock is not built (it needs SigV4 signing).
- Approvals bind a credential through `navyix_ai.approval.credential_id`. `navyix_ai.execute` and `navyix_lifecycle.execute` were regenerated in the same migration (202611140013); only the BYOK lines changed. Only owners approve. Admins can manage keys but cannot approve their use.
- Admins as well as owners may add, rotate, disable and delete keys and edit prices (same rule as other org settings).
- A BYOK approval records a declared region (`global`, `us`, `eu` or `local`). Navyix cannot enforce where a third-party provider processes data.
- Connection tests use the documented model-list call. Azure has no data-plane list, so its test is a fixed 16-token request with no organization data. Every test writes a usage row.
- The default model chosen after a connection test is only a suggestion for new approvals. Each approval binds its own exact model.
- The usage cost is calculated when the row is written, from the organization price, otherwise the catalogue seed price; local runtimes and the fake provider cost 0. A later price edit does not change past rows.
- The usage CSV is built in the browser from the JSON rows. The browser proxy forwards only JSON; the API also has `GET /v1/orgs/:org/ai/usage.csv`.
- The organization export carries key metadata only: no ciphertext, nonce, tag or masked hint.
- Usage rows stay through member erasure. They keep the user id and are shown with the erasure pseudonym. Only the operator organization purge deletes them.
- Logos come from `simple-icons@16.36.0` (a CC0 devDependency) and are embedded at sync time. OpenAI, Azure, Groq, Cohere and xAI get monograms. The `x` icon (X Corp) is not used for xAI.
- Provider calls connect to the DNS address that was validated (pinned), not to a second lookup.
