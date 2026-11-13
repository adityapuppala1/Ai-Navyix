# Deployment and rollback runbook

Status: procedure derived from the repository. **No environment was deployed to and no rollback was rehearsed.**
Deployment to any shared environment needs explicit release approval (see the checklist). Production flags stay
off until the G6 gate is accepted.

## What is deployed

| Component | Source | How it runs |
| --- | --- | --- |
| API | `apps/api` (NestJS 11), image `apps/api/Dockerfile` | `node apps/api/dist/main.js`, port from `API_PORT` (default 4000), host from `API_HOST`. Image default is `NAVYIX_API_ENABLED=false`. |
| Web | `apps/web` (Next.js), image `apps/web/Dockerfile` | `next start`. Serves the workspace and the browser session boundary under `/api/browser`. |
| PostgreSQL 17 | external | Runtime login `navyix_app` (member of `navyix_runtime`), session login `navyix_browser`, plus a separate administrative identity for migrations only. |
| Identity provider | external (OIDC) | Not part of this repository. The Keycloak in the labs is disposable. |

Images are not published or signed by anything in this repository. A release-candidate digest is a G6 exit item and
must come from your registry.

## Order of operations for a release

1. **Freeze and identify the candidate.** Record the commit SHA, the lockfile (`pnpm-lock.yaml`) hash and, once images are built
   and pushed, their digests. The release record must name these exactly.
2. **Run the gates on that commit**, on a clean checkout with `CI=1 pnpm install --frozen-lockfile`:
   `node scripts/test-workspace.mjs`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm audit --prod`,
   `python tests/run_browser_matrix.py`, `python tests/accessibility_audit.py`,
   `node scripts/integration-lab.mjs --run --full --report <new path>` and
   `node scripts/connected-lab.mjs --run --report <new path>` (needs `pnpm build` first). Reports are never overwritten.
3. **Back up** the target database before any migration (see [backup-restore.md](backup-restore.md)). Record the backup identifier and verify it
   restores (the drill: `node scripts/restore-drill.mjs --run`).
4. **Apply migrations first, with the administrative identity, before any new code serves traffic:**
   ```sh
   pnpm --filter @navyix/api db:migrate:deploy
   ```
   This runs `prisma migrate deploy` (see `apps/api/package.json`) using `DATABASE_URL` and `MIGRATION_DATABASE_URL`. The migration identity is for
   migrations only; never run the API under it. Migrations are forward-only and ordered by directory name
   (`apps/api/prisma/migrations/`, currently `202611110001` to `202611130009`). The four `NOLOGIN` executor roles
   (`navyix_team_executor`, `navyix_invitation_executor`, `navyix_lifecycle_executor`, `navyix_ai_executor`) are created by
   the migrations themselves; `navyix_runtime`, `navyix_app` and `navyix_browser` come from `apps/api/prisma/roles.sql` and
   `browser-roles.sql`, which an administrator applies once, before the first migration, and which contain no passwords.
5. **Deploy the API** with `NAVYIX_API_ENABLED=true` only if the target is meant to serve business APIs (it is `false` by default).
   Startup runs every enabled feature's `assertRuntime()` and exits non-zero if the role is a superuser/owner/`BYPASSRLS`, if forced RLS is missing or if a
   migration/role is absent. Check `GET /v1/health` (liveness) and `GET /v1/health/ready` (database reachable; `503` with
   `database-unavailable` otherwise).
6. **Deploy the web** with the matching origin settings (`NAVYIX_PUBLIC_ORIGIN` must be the exact public origin; `NAVYIX_API_ORIGIN` the API).
   Confirm `GET /workspace` returns 200 and a sign-in completes through the real identity provider.
7. **Enable features one at a time** (see below), each on API **and** web where the screen needs both, verifying after each.
8. **Smoke test** with a non-customer organization: sign in, open a project, add and review a requirement, read readiness.
   Cross-organization reads must return `404`.

## Feature flags (all default off)

Every flag must be exactly `true` or `false`; anything else aborts startup. Dependent flags require `NAVYIX_API_ENABLED=true`.

| Flag | Feature | Notes |
| --- | --- | --- |
| `NAVYIX_API_ENABLED` | Authenticated workflow API | Master switch for all others |
| `NAVYIX_TEAM_ENABLED` | Project team access | |
| `NAVYIX_JOURNAL_ENABLED` | Evidence history | |
| `NAVYIX_DIRECTORY_ENABLED` | Organization discovery | |
| `NAVYIX_INVITATIONS_ENABLED` | Invitations | Needs `NAVYIX_INVITATION_KEY` and the approved HTTPS UserInfo URL |
| `NAVYIX_LIFECYCLE_ENABLED` | Members, usage, export, deletion requests | |
| `NAVYIX_GITHUB_ENABLED` | GitHub evidence | Needs `NAVYIX_GITHUB_CONNECTIONS` |
| `NAVYIX_AI_ENABLED` | Approved-source AI drafts | Provider `anthropic` needs `ANTHROPIC_API_KEY`. `fake-lab` is refused when `NODE_ENV=production`. |
| `NAVYIX_BROWSER_ENABLED` (web) | Browser session boundary | |

Production-like environments must never set `NAVYIX_ALLOW_HTTP_LOOPBACK` (a lab-only allowance for plain HTTP on loopback).

## Rollback (non-destructive)

The rule: **roll the application and flags back; never reverse data.** Migrations are not rolled back by dropping objects, and
no policy is weakened to make an old build start.

| Situation | Action |
| --- | --- |
| A new feature misbehaves | Set that feature's flag to `false` on API and web and restart. Data, audit rows and migrations stay. |
| The new API build is faulty | Redeploy the previous image digest. Do not assume the previous build tolerates a newer schema: this has not been tested for any migration pair, so check the migration's changes against the previous build (or restore the pre-migration backup) before relying on it. |
| The new web build is faulty | Redeploy the previous web image. Sessions (`browser_auth.sessions`) survive; users stay signed in unless the session key changed. |
| A migration failed part-way | Stop. Do not edit `_prisma_migrations` by hand. Restore the pre-migration backup into a fresh database (see backup-restore), verify, and switch over; investigate on the failed copy. |
| Data was corrupted by a bug | Treat as an incident ([incident-response.md](incident-response.md)). Restore into a separate database and reconcile; do not restore over production without a documented decision. |

Never roll back by deleting rows, dropping the `navyix_*` schemas, disabling forced RLS, granting `BYPASSRLS`, or pointing the API at
the administrative login. Rollback after a deletion has been processed does not bring the organization back
(`docs/DATA_LIFECYCLE.md`).

## Not verified here

Image build reproducibility and signing, registry, orchestration, health-check wiring, zero-downtime behaviour, connection draining,
reverse proxy and TLS termination, `Host` allowlisting (recommended in `docs/SECURITY.md`) and every real-environment step above.
