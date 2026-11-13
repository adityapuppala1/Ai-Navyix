# Secrets and key rotation runbook

Status: procedures derived from how the code uses each secret. **No rotation was rehearsed in any environment.** Behaviour statements below are taken from
the code (cited); anything marked "unverified" depends on your identity provider, database host or secret manager and must be confirmed by the owner.

General rules: secrets live only in the approved secret manager and the process environment; never in Git, tickets, chat, images, build logs or report files
(the labs' reports are redacted for exactly this reason). Rotate immediately after any suspected exposure. After rotating, confirm the old value no
longer works, not just that the new one does.

| Secret | Used by | Format | Rotation changes what |
| --- | --- | --- | --- |
| `NAVYIX_SESSION_KEY` | Web (`packages/browser-session`) | 64 hex characters (32 bytes) | Seals login transactions and sessions with AES-256-GCM |
| `NAVYIX_OIDC_CLIENT_SECRET` | Web | provider-issued | Token exchange at sign-in (`client_secret_basic` or provider setting) |
| `NAVYIX_INVITATION_KEY` | API | 64 hex characters, distinct from the session key | HMAC of invitation codes |
| Database role passwords (`navyix_app`, `navyix_browser`, migration identity) | API, web, operators | provider/DBA policy | Every database connection |
| `ANTHROPIC_API_KEY` (`NAVYIX_AI_ENABLED=true`, provider `anthropic`) | API | provider-issued | Outbound AI provider calls |
| `NAVYIX_GITHUB_CONNECTIONS` (JSON, if GitHub evidence is enabled) | API | JSON with credentials | Outbound GitHub metadata reads |

Generate random keys with a CSPRNG, for example `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`, and send the value
straight to the secret manager.

## Session key (`NAVYIX_SESSION_KEY`)

What breaks: every existing browser session and in-flight sign-in becomes unreadable. A request with such a session gets `401 SESSION_INVALID`
("Sign in again"); the handler deletes that stored session (`packages/browser-session/src/handler.mjs`). Users re-authenticate; **no data is lost** and
no organization membership changes. There is no dual-key window: the key is a single value, so rotation signs everyone out.

Procedure:
1. Announce a short sign-out window. 2. Generate a new key and store it. 3. Update the web deployment's `NAVYIX_SESSION_KEY` on **all** replicas at the same time
(a mixed fleet makes half the requests fail). 4. Restart the web. 5. Sign in through the real provider and open a project. 6. Confirm an old cookie yields `SESSION_INVALID`.

## OIDC client secret (`NAVYIX_OIDC_CLIENT_SECRET`)

What breaks: sign-in (the code exchange at the token endpoint) fails whenever the web holds a secret the provider does not accept. Already-issued access tokens
and existing sessions keep working until they expire (sessions: 1 hour absolute, 15 minutes idle; the code stores no refresh token).

Procedure (whether the provider allows two secrets at once is **unverified**; check your provider):
1. Create the new secret at the provider (if the provider invalidates the old one at once, expect a sign-in outage until step 2 is finished).
2. Update the web secret and restart. 3. Sign in through the real provider. 4. Revoke the old secret at the provider. 5. Confirm a sign-in using the old value fails.

## Invitation key (`NAVYIX_INVITATION_KEY`)

What breaks: invitation codes are an HMAC of the invitation, so **outstanding invitations stop matching**. The service answers
`409 INVITATION_REISSUE_REQUIRED` ("The invitation key changed. Revoke the old invitation and create a new one", `packages/server/src/invitations.mjs`).
Accepted memberships are unaffected. All API replicas must hold the same key.

Procedure: list pending invitations first (the Invitations screen), rotate on all API replicas, restart, then revoke and recreate each pending invitation and
tell the recipients. Do not rotate during an onboarding event.

## Database role passwords

What breaks: connections fail as soon as a role's password changes and the running process still holds the old one; Prisma's pool and the session pool
(`NAVYIX_SESSION_POOL_ERROR` on the web) will report errors until restarted with the new value.

Procedure for `navyix_app` / `navyix_browser` (administrator, never the application):
1. `ALTER ROLE navyix_app PASSWORD '<new>';` in a maintenance window, 2. update `DATABASE_URL` (API) / `NAVYIX_SESSION_DATABASE_URL` (web) in the secret manager,
3. restart API and web (rolling restarts leave a window of failures: `/v1/health/ready` returns 503 `database-unavailable`), 4. confirm readiness, 5. confirm the old password is rejected.
The migration identity (`MIGRATION_DATABASE_URL`) is rotated by the DBA and used only for migrations and the operator scripts. Never run the API under it.
Never give `navyix_app` superuser, owner or `BYPASSRLS` to "fix" a rotation problem: the API refuses to start under such a role by design.

## AI provider key (`ANTHROPIC_API_KEY`)

What breaks: runs in flight when the key is replaced can fail; failed runs surface as a draft error and the run can be retried by the user. The key is never
logged or returned (`packages/server/src/ai-providers.mjs`, `docs/AI_ASSIST.md`). Startup with the provider enabled and a missing/short key fails closed.
Procedure: create the new key, update the API environment, restart, run one approved gap review in a non-customer organization, revoke the old key at the provider.
Provider, model, region, retention and customer approvals are separate decisions that are not made here.

## After any rotation

Record who rotated what and when (no values), check the monitoring signals in [monitoring-and-alerts.md](monitoring-and-alerts.md) for new `INTERNAL_ERROR`,
`NAVYIX_BROWSER_REQUEST_FAILED` or `401` spikes, and diarise the next rotation. Emergency rotation after exposure follows [incident-response.md](incident-response.md).

## Not verified here

Secret-manager integration, rolling-restart behaviour in your orchestrator, provider-side dual-secret support, scheduled rotation, and the leaked-secret
detection controls (secret scanning exists as a recommendation in `docs/SECURITY.md`, not as a configured control).
