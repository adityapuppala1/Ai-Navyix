# Security baseline
1. Default deny: initial API exposes health only. Implement OIDC issuer/audience/JWKS validation and server-side action RBAC before exposing tenant data. MFA for admins.
2. Tenant separation in SQL/RLS and every non-SQL path: objects, AI chunks, signed URLs, exports, caches, job workers, SSE. Do not trust organization IDs supplied by clients.
3. Managed secrets, restricted DB role, transaction-local RLS context, no owner/BYPASSRLS runtime, tenant-scoped FK/indices and negative DB pool tests.
4. Verify webhook HMAC and installation ID; inbox/outbox, idempotency, replay window, bounded retries and reconciliation.
5. Validate uploads; signed object URLs, malware/archive-bomb scans, no arbitrary URL fetch, no untrusted code execution in app processes.
6. AI only on approved paths/documents for approved purposes; recheck permission before model dispatch, enforce deletion/revocation on embeddings and caches, validate citations and tool arguments outside the model.
7. Never auto-waive mandatory release rules; exceptions must be authorized, scoped, time-limited and auditable.
8. Content Security Policy, CSRF with cookie auth, safe CORS, rate limits, least privilege, encryption, safe logs, vulnerability scanning and tested backups.
9. Cross-tenant, IDOR, prompt-injection, role-revocation, skipped-job, wrong-artifact, expired-exception, duplicate-event and restore-after-deletion tests before pilot.
10. No framework, database or AI control alone guarantees security; evaluate with real testing and independent review.

## Review: public-origin re-basing in the browser boundary (2026-11-13)

Scope: `publicOriginRequest()` in `packages/browser-session/src/runtime.mjs`, used by `apps/web/lib/browser.ts`
since commit `52bfaa4`. Under `next start`, `request.url` carries Next's internal listener URL, so the handler's
exact-origin check rejected every request. The request is now re-based onto the statically configured
`NAVYIX_PUBLIC_ORIGIN` before the handler runs; the handler no longer sees the request's own host.

**Finding fixed.** The helper resolved `pathname + search` as a *relative reference* against the configured
origin. A path beginning with `//` (e.g. `http://localhost:3000//evil.example/api/browser/session`) is a
network-path reference, so the re-based URL became `https://evil.example/...`. The handler then failed closed
(`HOST_DENIED`), so no request was mis-authorized, but the helper broke its own contract. It now assigns the
path and query as URL components and asserts the result stays on the configured origin. Regression test:
`packages/browser-session/test/runtime.test.mjs` ("keeps network-path-like paths on the configured origin").

**No other weakening found**, for these reasons:

- *Host-header attacks*: neither the old nor the new path trusts `Host`/`X-Forwarded-*`. Every redirect and
  callback URL (`/api/browser/login` → provider, `/callback` → `/workspace`) is built from `config.origin` /
  `config.callbackUrl`, never from the request. The `HOST_DENIED` check is now a tautology for requests that
  pass through `publicOriginRequest`; it was never the control against Host spoofing.
- *DNS rebinding*: a rebinding page runs on the attacker's host name, so the browser (a) does not send the
  host-only session cookie (`navyix-dev-session` / `__Host-navyix-session`, no `Domain`), and (b) sends its own
  `Origin`, which fails the exact `Origin === NAVYIX_PUBLIC_ORIGIN` check on every POST. Unauthenticated GETs
  return only "sign in" errors. Defence-in-depth gap: a Host allowlist at the reverse proxy is still
  recommended for production (it also stops cache poisoning of non-API routes); deliberately not added in the
  handler because proxies may rewrite `Host`.
- *Cross-origin requests without `Origin`*: every state-changing route requires `Origin` to equal the
  configured origin exactly (a missing header fails) plus `Sec-Fetch-Site: same-origin` when present, the
  per-session CSRF header, JSON content type and an idempotency UUID. Unchanged by the re-basing; the
  original headers are forwarded verbatim.
- *GET state changes*: GET routes are reads, except `/api/browser/callback`, which needs the single-use
  `state` plus the HttpOnly login-binding cookie (SameSite=Lax top-level navigation) and PKCE. The G4 export
  is deliberately a POST because it writes an audit event.
- *Cookie scoping*: cookies are `Path=/; HttpOnly; SameSite=Lax`, `Secure` + `__Host-` on HTTPS origins; the
  re-basing does not change `Set-Cookie`. Behind a TLS-terminating proxy `NAVYIX_PUBLIC_ORIGIN` must be the
  public `https://` origin so the secure cookie names are used.
- *Callback/redirect handling*: the provider `redirect_uri` is fixed (`config.callbackUrl`); query keys on the
  callback are allowlisted; the request body/method/signal are preserved and redirects are `manual`.

Operational requirement that follows: `NAVYIX_PUBLIC_ORIGIN` must be the exact origin users reach. Exposing
the Next listener on additional host names does not widen access (cookies and Origin bind to the configured
origin) but those hosts will see failing sign-in.

## Review: connected-lab membership seeding (2026-11-13)

`membershipSql()` in `scripts/lib/connected-lab.mjs` inserts `User`/`Membership`/`AuditEvent` rows for the
lab's contributor/reviewer/viewer accounts. It is not an authentication bypass:

- It runs only inside `execute()` after `--run`, through `docker exec … psql -U postgres` against the per-run,
  labelled, tmpfs PostgreSQL container that the same run created and removes; it has no network database
  input and no environment-variable entry point.
- Rows are keyed by the provider's `(issuer, subject)` of users that exist only in the per-run Keycloak realm
  with random passwords; users still sign in through the real login form and tokens are fully verified.
  Inserting a membership row grants nothing without such a token.
- It writes an `organization.member.provisioned` audit row marked `{"administrativeOperation":true,"lab":"connected"}`.
- No application module imports it; the API and web have no code path that creates memberships except the
  guarded invitation function and the administrative `bootstrap-organization.mjs` (explicit confirmation flag
  and migration credentials).

Since G4 the lab no longer relies on SQL for every member: `inviteeA` joins only through the product invitation
flow (create → verified-recipient preview → accept), so onboarding is exercised without the seeding path.
Do not copy `membershipSql()` into product code; production membership changes go through invitations,
`bootstrap-organization.mjs`, or a reviewed administrative change.

## G4 lifecycle controls

See `docs/DATA_LIFECYCLE.md`. One `SECURITY DEFINER` function (`navyix_lifecycle.execute`) owned by the
NOLOGIN, NOINHERIT, non-BYPASSRLS `navyix_lifecycle_executor`; forced RLS on its three tables; the runtime role
has only `EXECUTE`. Its executor may switch `Membership.active` and switch project access **off**, never on
(`WITH CHECK (... AND NOT active)`), and cannot update identity or organization rows (lock-only policies).
Self-service deletion never deletes; destructive processing is `apps/api/scripts/process-deletion-request.mjs`,
which refuses RLS-subject logins and requires request ID, `--execute`, `--confirm-slug` and
`CONFIRM_ORG_DELETION=<org-id>`.

## G5 approved-source AI controls (2026-11-13)
- Separate `navyix_ai` schema with forced RLS; only `navyix_ai.execute` (SECURITY DEFINER, NOLOGIN non-bypass owner `navyix_ai_executor`, fixed `search_path`, `row_security=on`) touches it. `PrismaAiRepository.assertRuntime` refuses to start otherwise; the runtime role cannot read the tables or assume the executor (live-tested).
- Authority, approval scope, source selection, size caps and per-organization budgets are enforced in that function before any record is read or anything is sent; approval and project access are re-checked when a run completes.
- Provider key: only `ANTHROPIC_API_KEY` in the API environment; non-enumerable in config and adapter; provider error bodies are never echoed or logged.
- Prompt-injection hardening, citation validation and draft labelling: see `docs/AI_ASSIST.md`. These reduce, not eliminate, risk from a real model; real-model behaviour is NOT proven.
- The fake adapter is refused in production. The operator deletion purge covers `navyix_ai` tables.
