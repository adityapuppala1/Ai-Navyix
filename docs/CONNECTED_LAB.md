# Connected lab (delivery gates G3 and G4)

`scripts/connected-lab.mjs` runs the rendered Navyix workspace end to end against a real, disposable
OpenID Connect provider and a disposable PostgreSQL. It is a manual developer command: no CI trigger,
no cloud resource, no customer data.

## Commands

```sh
node scripts/connected-lab.mjs                    # read-only prerequisite check; creates nothing
node scripts/connected-lab.mjs --run [--report PATH] [--keycloak-image quay.io/keycloak/keycloak@sha256:DIGEST] [--python PATH]
```

The report path must not exist (never overwritten). Exit code 0 means `requested-checks-passed`
(or `prerequisites-passed` without `--run`); 1 failed or incomplete; 2 blocked; 130 interrupted.

Prerequisites (checked, never installed or pulled by the lab):

- Node 22+, installed workspace dependencies, and current builds: `pnpm --filter @navyix/api build`
  and `pnpm --filter @navyix/web build` (the lab runs `apps/api/dist/main.js` and `next start`).
- Local Docker context (Unix socket or Windows named pipe), Engine 28+. `DOCKER_HOST` overrides are refused.
- Images present locally: `postgres:17-alpine` and `quay.io/keycloak/keycloak:26.4` (or a reviewed digest).
  Pull them yourself, once: `docker pull quay.io/keycloak/keycloak:26.4`.
- `openssl` on PATH (per-run CA), Python with Playwright and a Chromium (`tests/browser_path.py`).

## What `--run` does

1. Generates every secret randomly in memory: database passwords (admin, `navyix_app`, `navyix_browser`),
   session key, invitation key, OIDC client secret and one password per test user.
2. Creates a one-day CA and a `127.0.0.1` server certificate; the CA private key is deleted immediately.
3. Starts PostgreSQL (tmpfs, TLS on, published on `127.0.0.1` only), applies `roles.sql` and
   `browser-roles.sql`, assigns the per-run passwords, and runs `prisma migrate deploy`.
4. Starts Keycloak (`start-dev`, HTTPS only, `127.0.0.1` only) importing realm `navyix-lab`: one
   confidential client (`client_secret_basic`, PKCE S256, no password/implicit grant), RFC 9068 `at+jwt`
   access tokens with audience `navyix-api` and scope `navyix/workflow`, and five users. The import file
   exists on the host only for the copy. Discovery must match the pinned issuer/JWKS/authorize/token URLs.
5. Creates organizations A and B with `apps/api/scripts/bootstrap-organization.mjs` (owner by verified
   issuer + subject), then provisions org-A contributor, reviewer and viewer memberships with administrative
   SQL. Keycloak subjects map to app users only through `(issuer, sub)`; no claim grants a role.
6. Starts the API (`navyix_app` login) and `next start` (`navyix_browser` login with `sslmode=verify-full`
   against the lab CA) with API, browser, team, journal, directory and invitation flags set only in those
   child processes. `NODE_ENV=test` and `NAVYIX_ALLOW_HTTP_LOOPBACK=true` permit the HTTP loopback web/API
   origins; the identity provider and the session database remain verified TLS. Node trusts the lab CA via
   `NODE_EXTRA_CA_CERTS`; Chromium trusts only the leaf key via `--ignore-certificate-errors-spki-list`.
7. Runs `tests/connected_lab_browser.py` (25 declared checks) and records each as passed, failed or not-run.
8. Stops processes, removes only containers carrying this run's label, confirms none remain, and deletes
   the TLS directory. A failed cleanup fails the run.

Artifacts: `.navyix/connected-lab/<runId>/artifacts/` (git-ignored) holds screenshots and the two
downloaded JSON exports. The report contains no passwords, tokens or connection strings.

## What it proves

Real Authorization Code + PKCE login through a real provider's form; JWKS/JOSE verification by the web
boundary and the API; HttpOnly session cookie; the Next production build and Nest API against PostgreSQL
with RLS; the Design -> Build -> Test -> Readiness journey including failing/passing imports, saved
assessment, reload persistence and real downloads; exact-target rejection; owner/contributor/reviewer/viewer
limits enforced by the server; foreign-organization denial at the API and independently at PostgreSQL;
CSRF/foreign-Origin and bearer-header refusal; cross-tab logout; server-side session expiry; team and
evidence-history screens in the same session.

## G4 customer-lifecycle checks (added 2026-11-13)

The same run (`NAVYIX_LIFECYCLE_ENABLED=true` in the child environments) adds three Keycloak users who have
**no membership row** (`inviteeA`, `revokedA`, `expiredA`; never provisioned by `membershipSql()`) and checks,
through the real sign-in and rendered screens: invitation creation by the owner (only a hash is stored),
acceptance by the verified recipient who then sees the organization without being given its UUID, replay of the
used code by the same recipient and by another verified account, revoked and expired codes, suspension on the
Members screen denying the member's next request and reactivation restoring it, removal ending organization and
project access with an audited trace, last-owner protection, org B denial on every lifecycle endpoint, the usage
card matching PostgreSQL counts, and the owner export as an actual browser download (org A only, no token
hashes, audited). Preview→accept pairs wait 1.3 s because recipient verification is rate limited per subject.

## What it does NOT prove

- A production identity provider (e.g. Cognito, `cognito-access` profile) or its account lifecycle.
- HTTPS public origins, `__Host-` cookies and reverse-proxy behavior (the lab uses HTTP loopback origins).
- Firefox, WebKit, mobile browsers, accessibility certification, load, availability, backup/recovery.
- Real token expiry over time (expiry is simulated by moving the server session's expiry into the past).
- Provider-side logout: signing out of Navyix leaves the Keycloak SSO session active (documented behavior).
- GitHub evidence collection (disabled in the lab).
- Real invitation expiry over time (the expired case shifts the stored timestamps with administrative SQL).
- Organization deletion processing (the operator script is exercised by the strict integration lab instead).
- App container images. Keycloak `start-dev` is not a production configuration.

## Cleanup

Normally automatic. If a run is killed hard, list leftovers with
`docker ps -a --filter label=io.navyix.connected-lab.run` and remove only those after review; delete
`.navyix/connected-lab/<runId>/` when the artifacts are no longer needed.

## G5 approved-source AI checks (added 2026-11-13)
The lab sets `NAVYIX_AI_ENABLED=true`, `NAVYIX_AI_PROVIDER=fake-lab` (deterministic fake adapter; no key, no network provider). Five checks after the G4 journey: `ai-approval-owner` (owner approves sources in the UI; row + audit), `ai-viewer-denied` (viewer cannot approve or run), `ai-contributor-run` (contributor gap review through the UI; FAKE-labelled draft cites only records sent; audited), `ai-revoke-blocks` (owner revokes in the UI; next run 403, no new run row), `ai-foreign-denied` (org B owner 404 on every org A AI endpoint). It does NOT exercise a real model, provider region/retention, or draft quality.
