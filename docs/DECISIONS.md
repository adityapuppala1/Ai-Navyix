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
