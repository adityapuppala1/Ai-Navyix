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
