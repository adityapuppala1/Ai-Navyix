# G3 validation record — connected user journey (2026-11-13)

Branch `main` (base commit `79204ef` plus the uncommitted changes listed below). Windows 11 host,
Node 24.18.0, pnpm 9.15.9, Python 3.14.7 + Playwright 1.61.0, Chromium 149.0.7827.55 (Playwright
bundled), Docker Desktop context `desktop-linux`, Engine 29.9.3, OpenSSL 3.5.9.

## Executed evidence

Builds (same tree as the run): `pnpm --filter @navyix/api build`, `pnpm --filter @navyix/web build` (Next 15.5.29).

```sh
node scripts/connected-lab.mjs --run --report .navyix/connected-lab/g3-report-2026-11-13-final.json
```

Run `dd75e2d7-c228-4ff9-89d5-2ee466edd95a`, 16:42:09–16:44:09 UTC, exit 0, status
`requested-checks-passed`: **25 declared checks, 25 passed, 0 failed, 0 not run**. Cleanup: both labelled
containers removed and none remaining. An earlier run (`65107be7-…`) with the same result preceded two
cosmetic test-code edits; the run above is the record. Report and artifacts (13 screenshots, downloaded
`report-template.json` and `assessment-snapshot.json`) are in `.navyix/connected-lab/` (git-ignored); the
report was scanned for password prefixes, connection strings and JWTs (none present).

Images (local, never pulled by the lab; Keycloak pulled once manually):

- `quay.io/keycloak/keycloak:26.4` → version 26.4.7, ID/digest `sha256:9409c59bdfb65dbffa20b11e6f18b8abb9281d480c7ca402f51ed3d5977e6007`
- `postgres:17-alpine` → `sha256:d3244e8ce3f165ee3c93d9c4a4b1d0fe48b3a89e2287b717fdcbbde92d405065`

| Check | Result / trace |
| --- | --- |
| Owner signs in via Keycloak login form (code + PKCE S256, `client_secret_basic`, at+jwt) | passed; cookie `navyix-dev-session` HttpOnly, SameSite=Lax, not readable by script |
| Directory scoped to memberships | passed; owner A sees only “Lab Org A”, owner B only “Lab Org B” |
| Create project; requirement+review, design+review, build, test | passed; revision 7 |
| Template export | passed; real download, BLD-001, exact digest |
| Failing import → Blocked; passing retest → Ready; save assessment | passed |
| Reload persistence | passed (records and saved assessment reloaded from PostgreSQL) |
| Snapshot export | passed; real download, status Ready, same digest |
| Exact-target validation | passed; wrong digest rejected (“Report artifact or environment does not match the selected build.”), revision unchanged |
| DB trace | revision 10, 10 command receipts, 1 snapshot, 10 project audit events |
| Team screen grants | passed; project roles OWNER/CONTRIBUTOR/REVIEWER/VIEWER active |
| Evidence history screen | passed (same session; empty history) |
| Contributor | added a requirement; assessment.create → 403 FORBIDDEN |
| Reviewer | requirement add → 403 (UI shows server denial); assessment saved |
| Viewer | requirement.add, assessment.create, project create → 403; UI shows denial; revision unchanged |
| Foreign tenant (org B owner) at API | list/read/readiness/team/write/create on org A IDs and cross-org path → 404 NOT_FOUND, no data |
| Foreign tenant at PostgreSQL (independent) | `SET ROLE navyix_app` with B identity: 0 projects/states/memberships in org A context; 0 target rows in B context; org A revision unchanged |
| CSRF | missing token → 403 CSRF_DENIED; foreign Origin command and logout → 403 |
| Supplied bearer header | 400 COOKIE_SESSION_REQUIRED |
| Cross-tab logout | second tab cleared, cookie removed, reload stays signed out |
| Session expiry | server session moved past expiry in the DB → workspace returns to sign-in; `/api/browser/session` 401 |
| Page errors | none |

Regression commands:

- `node scripts/test-workspace.mjs`: 1088 tests, 1080 passed, 0 failed, 8 skipped (baseline 1076/1068/0/8; +11 lab unit tests, +1 runtime test).
- `pnpm lint`: exit 0. `pnpm typecheck`: exit 0.

## Bug found and fixed

**Every browser-boundary request was rejected under `next start` (HOST_DENIED).** Next.js builds a route
handler's `request.url` from its internal listener (`http://localhost:PORT`), not the public origin, so the
handler's exact-origin check failed for all requests in a production-mode server. Fix:
`publicOriginRequest()` in `packages/browser-session/src/runtime.mjs`, used by `apps/web/lib/browser.ts`,
re-bases only path + query onto the configured `NAVYIX_PUBLIC_ORIGIN`. Host/X-Forwarded headers remain
untrusted; Origin/CSRF checks are unchanged. Regression test in `packages/browser-session/test/runtime.test.mjs`;
the source-shape assertion in `scripts/test/deployment-boundaries.test.mjs` was updated to require the wrapper.

## Configuration facts (not relaxations of product checks)

- `NODE_ENV=test` + `NAVYIX_ALLOW_HTTP_LOOPBACK=true` for the HTTP loopback web/API origins (documented).
- The production Next build always requires `sslmode=verify-full` for the session login; the lab's
  PostgreSQL serves TLS from a per-run CA so this is real. The API/migration logins use `sslmode=disable` on loopback.
- Session expiry was simulated server-side; real token-lifetime expiry was not waited out.
- App logout does not end the Keycloak SSO session; re-sign-in reused it (recorded in the report notes).

## Not proven / not run

Production IdP (Cognito, `cognito-access`), HTTPS public origin with `__Host-` cookies behind a real proxy,
Firefox/WebKit/mobile, cross-browser cookie behavior, accessibility certification, load/availability/recovery,
invitation acceptance (flag enabled, flow not exercised), GitHub evidence collection (disabled), app container
images, Keycloak in production mode. The lab is a manual developer command; no CI workflow was changed or dispatched.

## Files

New: `scripts/connected-lab.mjs`, `scripts/lib/connected-lab.mjs`, `scripts/test/connected-lab.test.mjs`,
`tests/connected_lab_browser.py`, `docs/CONNECTED_LAB.md`, this record. Changed: `apps/web/lib/browser.ts`,
`packages/browser-session/src/runtime.mjs`, `src/index.mjs`, `src/index.d.mts`, `test/runtime.test.mjs`,
`scripts/test/deployment-boundaries.test.mjs`, `README.md`.
