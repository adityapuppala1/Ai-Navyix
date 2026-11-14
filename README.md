# Navyix — Design, Build, Test & Readiness

Navyix connects requirements, design decisions, builds, test evidence and explainable readiness
assessments. It includes a **working local workflow** and an **opt-in server-side workflow implementation**
inside the existing Next.js/NestJS/PostgreSQL foundation. It is **not a production-ready multi-tenant SaaS**.

## One-click install and run (Windows, macOS, Linux)

Start from a fresh machine: you do **not** need Node.js first. The installer detects your system, shows what it is about to
install and from where, asks once, installs what is missing, then sets up and starts Navyix.

| OS | One click | Check first, change nothing |
| --- | --- | --- |
| Windows 10/11 | double-click `install.cmd` (or run it in a terminal) | `install.cmd --dry-run` |
| macOS | `sh install.sh` | `sh install.sh --dry-run` |
| Linux, including WSL | `sh install.sh` | `sh install.sh --dry-run` |

(`sh` is used so it works even when your checkout did not keep the executable bit.) Options (all three entry points): `--yes` unattended, `--dry-run` print the plan only, `--no-start` set up without starting,
`--user-local` use the official Node.js download in `.navyix/runtime` (no package manager, no admin rights).

What it installs and where it comes from:

- **Node.js** (the version in `package.json` `engines`, currently 22.16 or newer): Windows `winget` (OpenJS.NodeJS.LTS); macOS
  Homebrew (`brew install node`); Linux `apt`, `dnf`, `pacman` or `zypper` when the distribution's Node is new enough and you
  have root or sudo. Otherwise (no package manager, no admin rights, or an old distribution Node) it downloads the official
  Node 22 build from nodejs.org, **verifies its SHA-256 against the published `SHASUMS256.txt`**, and unpacks it into
  `.navyix/runtime/node` inside this checkout. `navyix.sh`, `setup.cmd`, `start.cmd` and `stop.cmd` find that copy
  automatically. The tarball's GPG signature is not checked.
- **pnpm**: through corepack, pinned to the version in `package.json`, during setup. Nothing is installed globally with npm.
- **Docker** is only detected and reported. The app does not need it; the acceptance labs and a local database do. It is never
  installed or started by these scripts, and they never touch containers or ports of other projects.
- No secrets or default credentials are written. `.env` is copied from `.env.example` (local development values only).

Exit codes: `0` ok, `1` a step failed, `2` bad option, `3` unsupported OS or CPU, `4` consent needed (non-interactive without
`--yes`), `5` checksum mismatch (nothing installed), `6` a required tool is missing. Running it again is safe: it reports
"nothing to install" and continues.

### Day to day

| Action | Windows | macOS / Linux | Any OS |
| --- | --- | --- | --- |
| Install prerequisites + dependencies | `setup.cmd` | `./navyix.sh setup` | `node scripts/navyix.mjs setup` |
| Start web + API | `start.cmd` | `./navyix.sh start` | `node scripts/navyix.mjs start` |
| Stop | `stop.cmd` | `./navyix.sh stop` | `node scripts/navyix.mjs stop` |
| Status / restart | | `./navyix.sh status` | `node scripts/navyix.mjs status\|restart` |
| Diagnose and fix | | `./navyix.sh doctor` | `node scripts/navyix.mjs doctor` (`--check` changes nothing) |

(`pnpm app:setup`, `app:start`, `app:stop` and `app:status` are equivalent shortcuts.)

- **Setup** checks Node, provisions pnpm (corepack, then `npx`; it never installs anything globally), checks registry reachability,
  creates `.env` from `.env.example`, installs dependencies, generates the Prisma client and syncs the workbench assets. A failed
  install is retried automatically: frozen/normal install, lockfile refresh, `pnpm store prune`, then a clean `node_modules` force install.
- **Start** runs the Next.js web app (preferred port 3000) and the NestJS API (preferred port 4000) as **one instance per checkout**.
  A second `start` reports the running instance; a lock prevents two simultaneous starts. If a preferred port is taken, the next free
  port is chosen and printed. If startup fails it inspects the logs and retries with a fix: new ports, reinstall for missing modules,
  or Prisma regeneration.
- **Stop** terminates the process tree of both services. State, PIDs and logs live in `.navyix/` (git-ignored).
- **Doctor** diagnoses and fixes what is safe: a missing `.env` (copied from the example), a stale production build in
  `apps/web/.next` that would break the dev server, a missing Prisma client, out-of-date workbench assets, stale state and lock
  files. A busy port is reported and left alone (Navyix will use the next free port; it never stops another program). Anything
  it cannot fix is listed with the exact next command, and the exit code is 1 while something still needs you.
- The default API mode (`NAVYIX_API_ENABLED` unset) needs **no database**. The launcher never migrates a database, creates a branch,
  dispatches CI or deploys.

### What was actually run

| Where | What | Result |
| --- | --- | --- |
| Windows 11, Node 24 (this developer machine) | `install.cmd --dry-run` and `install.cmd --yes --no-start` (real runs, Node already present, so the install step was skipped), setup/start/stop/doctor | plan printed, nothing changed; doctor found and reported a stale `.next` and port 3000 held by another project (left alone) |
| Ubuntu 24.04 container (root, apt, no curl, no Node) | `install.sh --yes` end to end | installed curl with apt, downloaded Node 22 with a **verified checksum**, ran setup, started web and API: `/workspace` HTTP 200, `/v1/health` ok, then stop, then a second run reported "nothing to install" |
| Injected platform data (unit tests, `scripts/test/install-plan.test.mjs`) | the plan for Ubuntu/Debian, Fedora, Arch, openSUSE, Alpine-like (no package manager), no root, arm64, WSL, macOS with and without Homebrew, Windows with and without winget, unsupported CPU/OS, missing consent | plans and exit codes as documented |

**Not run:** macOS (cannot be run on this machine; its Homebrew and tarball paths are unit-tested plan logic only), Linux
`dnf`, `pacman` and `zypper` installs (plans are unit-tested, the package commands were never executed), the Windows `winget`
install and the Windows zip fallback (plans tested; the downloads were not executed), Windows ARM64, Apple Silicon.

## Onboarding tour, What's new and versions

- **Tour.** The first time you open a page, a small prompt (not a pop-up you must answer) offers a one-minute tour. It explains
  what the page or tab is and how to use it, step by step, with a spotlight on the element, a step counter ("3 of 8"), Back, Next,
  Skip and Done. Escape closes it; arrow keys move; Tab stays inside the popover; focus returns to where you were. At 360 px it is a
  bottom sheet. It honours reduced motion. Wording follows your role where the screen knows it (an Owner sees the approval and
  member steps, a Viewer is told what they can read and that changes need a Contributor); on the local workbench, which has no
  roles, it is the full tour and says it is a local preview. **The tour only explains. It never grants, implies or bypasses a
  permission; the server decides access.** Completion or skipping is remembered per page and user in the browser (localStorage,
  with a safe fallback when storage is blocked).
- **Restart any time:** profile menu in the top bar, then **Restart tour** (this page) or **Tour of the whole app** (every enabled
  page, one after another). On the local workbench the same items are in the account menu and **Restart tour** is in the command
  palette (Ctrl or Cmd + K).
- **What's new:** profile menu, then **What's new** shows the release notes for every version, each with a "What is not proven" list.
  A dot appears on the profile button while there is a version you have not opened.
- **Versions.** The single source is `apps/web/workbench/releases.mjs`. `node scripts/release-notes.mjs` regenerates
  `CHANGELOG.md` and `docs/releases/v<version>.md` from it (`--check` fails when they drift; a test does the same). The root and
  every workspace `package.json` carry the current version, **0.9.0**. Versions below 1.0.0 are pre-release: no delivery gate
  is accepted for production. No git tags are created.
- **What was checked:** the tour, profile menu and What's new are covered by `tests/tour_browser.py` on Chromium, Firefox and WebKit
  against the real served modules with a synthetic API (44 checks). No screen reader and no real device was used, so whether a
  real person finds the tour clear is **not** established.

## Architecture guide and submission documents

- [docs/navyix-architecture.html](docs/navyix-architecture.html) is one self-contained interactive page (open it from disk; no network needed): clickable 2D and 3D architecture, eight interactive diagrams, request-flow stepper, role matrix, use cases, a 41-screen walkthrough, sortable tables, the repository documents rendered, and the status and limits.
- [docs/submission/Navyix_Technical_Architecture.docx](docs/submission/Navyix_Technical_Architecture.docx) and its [PDF](docs/submission/Navyix_Technical_Architecture.pdf) are the written technical and architecture document (97 pages) for product v0.9.0.
- Both describe a **locally verified development build**: 0 of 6 delivery gates are production-accepted, no real AI or CI provider was used, and screenshots use synthetic data. They are a snapshot of 14 November 2026; `docs/PROJECT_STATUS.md` is the authoritative current record.

## Try the actual workflow now

Node.js 22+ is enough; no package download, database or API key is required for the local preview:

```sh
node scripts/preview-workflow.mjs
```

Open the printed address, normally `http://127.0.0.1:4173`. Create a project or choose **Explore sample
workflow**. Add requirements and designs, record a build, define tests, import results, inspect readiness,
resolve a blocker with a retest, save an assessment and export its evidence. Sample records are synthetic;
new projects start empty. Build recording does not compile code; importing results does not run tests.

**The default browser mode still stores local records.** Use non-sensitive data only. Local project separation
and review buttons are not authentication, RBAC or tenant isolation. The opt-in connected browser mode below
uses a separate server session and never imports local records automatically.

## New increment: opt-in browser sign-in and server workspace

The same `/workspace` route can use the existing workflow screens with a server transport after explicit
`NAVYIX_BROWSER_ENABLED=true` configuration. Default remains false. This is implemented code, not an
already-deployed login experience. Real IdP/PostgreSQL and full Next/Nest validation are still required.

- Authorization Code + PKCE, state/nonce checks, server-side encrypted token storage and opaque HttpOnly cookies.
- Same-origin/CSRF-checked, allowlisted forwarding to the existing tenant-authorized API.
- Shared workflow screens with server saves, server-returned readiness, conflict handling, session expiry and retry IDs.
- Separate session database role/schema; no user passwords, default administrators or token-paste login.
- No hosted AI connection, CI dispatch, automatic migration or deployment.

Read [BROWSER_WORKFLOW.md](docs/BROWSER_WORKFLOW.md) and the [current validation record](docs/VALIDATION_2026-11-12.md).
Run `node scripts/test-browser.mjs` for the dependency-light checks. The strict integration command is
`node scripts/test-browser.mjs --integration`; missing prerequisites make it fail rather than pass by skipping.

## Server-side workflow foundation

- Nest-mounted API for projects, workflow commands, result imports, readiness and assessment snapshots.
- Access-token verification adapter with issuer/audience/type/scope validation and Cognito access-token support.
- Database-loaded organization/project roles; no client-supplied role or auth bypass.
- Prisma/PostgreSQL repository, initial schema migration, forced RLS and restricted runtime role setup.
- Expected-revision writes, idempotency receipts, transactional audit and append-only-to-runtime snapshots.
- Default **disabled** until dependency, actual identity/database and full-build gates pass.

The implementation shares the exact readiness domain with the local UI. Read [SERVER_WORKFLOW.md](docs/SERVER_WORKFLOW.md)
for contracts, configuration, migration restrictions and the distinction between implemented code and verified deployment.
No database was provisioned or migrated and no cloud resource was created in this increment.

## Working local capabilities

| Area | Included |
| --- | --- |
| Requirements | Acceptance criteria, owners, revisions, local review records |
| Design | Decisions/tradeoffs linked to requirement versions |
| Builds | Commit SHA, artifact digest, environment and outcome |
| Tests | Versioned cases, steps, expectations, JSON report upload/paste |
| Readiness | Design/build/test/release evaluations and unknown/stale/failed evidence |
| History | Assessment snapshots and project/assessment JSON exports |
| Experience | Responsive views, light/dark themes, keyboard dialogs, reduced motion |

## Verification

```sh
node --test packages/workflow/test/*.test.mjs
node --test packages/server/test/*.test.mjs
```

The previous local-workflow increment recorded 65 Node checks and 25 offline Chromium checks; see
[its record](docs/VALIDATION_2026-11-11.md). The earlier server increment records **112 passing checks and
2 explicitly skipped integration gates**; see [the server validation record](docs/SERVER_VALIDATION_2026-11-11.md).
The passing checks include real loopback HTTP requests using test identity/storage adapters. They do NOT
prove JOSE signatures, PostgreSQL RLS, Nest wiring or browser sign-in. The strict integration mode fails
rather than skips when prerequisites are absent. Full application builds remain unverified because package
registry access is unavailable; no lockfile has been fabricated.

### Connected lab (G3: real sign-in, two organizations, rendered Next workspace)

```sh
node scripts/connected-lab.mjs                       # prerequisite check only; creates nothing
node scripts/connected-lab.mjs --run --report .navyix/connected-lab/report.json
```

`--run` starts a disposable loopback-only Keycloak and PostgreSQL (TLS from a one-day per-run CA), the
built Nest API and `next start`, and drives Chromium through real OIDC sign-in for owner, contributor,
reviewer, viewer and a foreign-organization user. All secrets are random per run and redacted; containers
are removed afterwards. Requires existing API/web builds and locally present `postgres:17-alpine` and
`quay.io/keycloak/keycloak` images (never pulled by the lab). See [docs/CONNECTED_LAB.md](docs/CONNECTED_LAB.md)
and the [G3 record](docs/G3_VALIDATION_2026-11-13.md) for what it does and does not prove.

### G6 local evidence (cross-browser, accessibility, restore drill, load baseline)

```sh
python tests/run_browser_matrix.py                       # 12 offline suites x chromium/firefox/webkit (python -m playwright install firefox webkit)
python tests/accessibility_audit.py                      # axe-core WCAG 2.2 AA scan, 360/1440 px, light/dark (dev-only dependency)
python tests/accessibility_keyboard.py                   # scripted keyboard, focus-trap and reduced-motion checks
node scripts/restore-drill.mjs --run --report <new path> # pg_dump -> second fresh container -> pg_restore -> integrity checks
node scripts/load-baseline.mjs --run --report <new path> # needs `pnpm build`; real API + PostgreSQL + Keycloak tokens, single machine
```

The suites also run on one engine through `NAVYIX_BROWSER_ENGINE=chromium|firefox|webkit`. Results and honest limits are in
[docs/G6_LOCAL_EVIDENCE_2026-11-14.md](docs/G6_LOCAL_EVIDENCE_2026-11-14.md); operating documents are in
[docs/runbooks/](docs/runbooks/README.md) and the checklist is [docs/PILOT_ACCEPTANCE_CHECKLIST.md](docs/PILOT_ACCEPTANCE_CHECKLIST.md).
**G6 is not accepted**: it needs a real environment, named owners and release approval.

## Full application development

The stack remains Next.js/React/TypeScript, NestJS and PostgreSQL/Prisma. The homepage Three.js component
is retained. The local workbench uses a shared native component and dependency-free domain exposed through
Next.js `/workspace`; the new API is mounted in Nest rather than introducing a second production server.

On a network-enabled development machine, configure `.env` locally, then:

```sh
corepack enable
corepack prepare pnpm@9.15.9 --activate
pnpm install --no-frozen-lockfile
pnpm --filter @navyix/api db:generate
pnpm --filter @navyix/api db:validate
pnpm test
pnpm typecheck
pnpm lint
pnpm build
pnpm dev
```

Review/commit the generated `pnpm-lock.yaml` and switch future installs to frozen mode. Follow the server
guide before creating database roles or applying its initial migration. Do not reset any existing database.
Business routes remain absent by default; only a developer who supplies real OIDC/database settings and
explicitly enables NAVYIX_API_ENABLED can expose them. This is not authorization to deploy the application.

## Structure

- `apps/web`: Next.js presentation and canonical workbench UI.
- `apps/api`: NestJS hosting, Prisma schema/migrations and explicit administrative scripts.
- `packages/policy`: original readiness/authorization helpers.
- `packages/workflow`: shared domain, local persistence and tests.
- `packages/server`: command service, authentication adapter, transactional repository, HTTP handler and tests.
- `packages/browser-session`: browser transport, OIDC/session handling and dedicated session storage.
- `scripts`: workbench asset synchronization and loopback preview.
- `tests/workflow_browser.py`: browser workflow checks with an explicit offline mode.
- `docs`: product plan, architecture, UI/security guidance and measured validation records.

Do not edit generated `apps/web/public/workbench` assets directly.

## Development agreements

Continue on **main only** until the user requests another branch. GitHub Actions remain **manual-only**;
ordinary pushes must not trigger CI/CD and no workflow is dispatched without the user's request.
See [AGENTS.md](AGENTS.md).

## Read next

**[Project status & next tasks](docs/PROJECT_STATUS.md)** · [Local workflow](docs/LOCAL_WORKFLOW.md) · [Server workflow](docs/SERVER_WORKFLOW.md) ·
[Implementation plan](docs/IMPLEMENTATION_PLAN.md) · [Security/RBAC](docs/SECURITY.md) ·
[UI/UX](docs/UX_SYSTEM.md) · [Foundation validation](docs/FOUNDATION_VALIDATION.md)

Next: resolve/build dependencies; validate real identity/PostgreSQL boundaries and the connected browser
against the actual Next/Nest deployment; add membership administration and trusted CI evidence; then
approved-source AI and production operations. Keep both feature flags disabled until their acceptance gates pass.

## Resumed browser increment: 12 November 2026

The browser-session implementation is now accompanied by target/context validation,
modal-accessible safe retries, and connected-component regression tests. The release remains
**disabled by default and not production-validated**. This increment passed 123 of 125 Node checks
(two real integrations skipped) and 22 offline Chromium behavior checks. See
[the current validation record](docs/VALIDATION_2026-11-12.md).

```sh
node scripts/test-browser.mjs
node scripts/verify-workspace.mjs
# Explicit local validation after installing/reviewing dependencies:
node scripts/verify-workspace.mjs --full
# Requires explicitly confirmed disposable databases:
node scripts/verify-workspace.mjs --integration
```

The verifier never installs packages, migrates a database, dispatches CI, creates a branch or deploys.
It blocks on missing prerequisites instead of reporting success. The browser component suite is:

```sh
python tests/connected_workflow.py --offline
```

Offline mode uses synthetic API data and an in-memory adapter, with no stylesheet/visual validation.
Omit --offline only in an environment that permits local HTTP browser navigation; that test uses a
local synthetic OIDC/BFF harness, not a real identity provider, Next.js, NestJS or customer database.
