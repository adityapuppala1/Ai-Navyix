# G6 local evidence (14 November 2026)

**G6 (controlled customer pilot) is NOT accepted and cannot be accepted from a local machine.** It needs a real, representative environment, real devices and assistive technology, named owners and
explicit release approval. This record contains only what was actually executed on one developer machine, with exact commands and results, followed by an explicit list of what was not done.
Base commit `71504ff` plus the uncommitted working-tree changes listed at the end. No branch was created, nothing was committed or pushed, no workflow was dispatched, nothing was deployed, and no customer data was used.

## Environment

| Item | Value |
| --- | --- |
| Host | Windows 11 Pro 10.0.26340, AMD Ryzen AI 9 HX 370 (24 logical CPUs), 31.1 GiB RAM |
| Node / pnpm | 24.18.0 / 9.15.9 (`CI=1` for installs) |
| Python / Playwright | 3.14.7 / 1.61.0 |
| Browsers (Playwright builds) | Chromium 149.0.7827.55, Firefox 151.0, WebKit 26.5 (Playwright's WebKit engine, **not Safari**) |
| Docker | 29.9.3 (local Windows named pipe context); images `postgres:17-alpine`, `quay.io/keycloak/keycloak:26.4`, already local, never pulled by the scripts |
| axe-core | 4.14.0, root **devDependency only** (nothing vendored into the product; injected by the tests from `node_modules`) |

## 1. Regression gates

| Command | Result |
| --- | --- |
| `node scripts/test-workspace.mjs` | **1166 tests: 1156 passed, 0 failed, 10 skipped** (integration tests that need a database and are skipped in this mode). Baseline was 1140 / 1130 / 0 / 10; the +26 are the new unit tests `scripts/test/restore-drill.test.mjs` (13) and `scripts/test/load-baseline.test.mjs` (13). |
| `pnpm lint` | exit 0 (web and api, `--max-warnings=0`) |
| `pnpm typecheck` | exit 0 (policy, api, web) |
| `pnpm build` | exit 0 (policy, api, Next production build); about 40 s |
| `pnpm audit --prod` | **No known vulnerabilities found** (unchanged: 0) |
| `CI=1 pnpm install --frozen-lockfile` | up to date; `pnpm-lock.yaml` gained only the `axe-core@4.14.0` dev entry |
| `node scripts/connected-lab.mjs --run --report .navyix/g6-connected-lab-20261114.json` | **41/41 checks passed**, 0 failed, 0 not run, containers removed (same as the baseline: no regression, run after all UI changes below against real Keycloak, real API and the real Next build) |

## 2. Cross-browser matrix

Command: `python tests/run_browser_matrix.py` (after `python -m playwright install firefox webkit`). The engine is chosen with `NAVYIX_BROWSER_ENGINE=chromium|firefox|webkit` (default chromium; helper `tests/browser_path.py`, shared by all suites).
Result file: `test-results/browser-matrix.json` (git-ignored). These are the existing offline/component suites with exact product source and CSS against synthetic APIs, **not** real-origin runs.

| Suite | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| workflow_browser | pass | pass | pass |
| connected_workflow | pass | pass | pass |
| ui_kit_browser | pass | pass | pass |
| team_browser | pass | pass | pass |
| journal_browser | pass | pass | pass |
| github_evidence_browser | pass | pass | pass |
| invitations_browser | pass | pass | pass |
| invitation_recovery_browser | pass | pass | pass |
| organization_workspace_browser | pass | pass | pass |
| organization_directory_browser | pass | pass | pass |
| members_browser | pass | pass | pass |
| assistant_browser | pass | pass | pass |

36 of 36 pass, 0 fail, 0 not run. The first full run had **two WebKit failures, both test-harness limitations** that were fixed in the tests (no product change):

1. `journal_browser` 360 px overflow check: after `set_viewport_size` WebKit re-lays out asynchronously, so `scrollWidth` still held the previous 1440 px value (`1440>360`). The suite now waits two animation frames before measuring (the measurement after settling passes).
2. `github_evidence_browser` Escape check: WebKit dispatches the native `<dialog>` cancel/close asynchronously, so an immediate `count()==0` raced; the suite now auto-waits (`expect(...).to_have_count(0)`).

Known platform behaviour (not a failure): WebKit/Safari excludes links from the default Tab order, which the keyboard script accounts for explicitly (see section 3). The connected lab (real origin, real sign-in) remains **Chromium only**.

## 3. Accessibility

### Automated WCAG 2.2 AA audit

Command: `python tests/accessibility_audit.py` (Chromium; writes `test-results/accessibility-audit.json`). axe-core `wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa` rules, **360 px and 1440 px, dark and light themes**, run through open shadow roots, with animation frozen so contrast is measured at rest. It runs the 12 suites with a scan hook (`tests/a11y.py`, inactive unless enabled) at 46 screen states, then starts the production Next server (all feature flags off) and scans the homepage, the real served workspace and three "feature off" pages. A deterministic design-token contrast check (`tests/token_contrast.py`) covers every text/ink token pair in both themes, because axe cannot judge text over gradients.

Coverage (51 distinct screen states = 46 from the suites + 5 Next-served pages; 196 scans): local workbench (empty onboarding, create-project dialog, overview, requirements, design, builds, tests, readiness, history), connected workbench (connect form, empty state, each view, records), team access, GitHub evidence, saved-observation history (capture, retry, drawer, list), invitations (issued, revoke dialog, recovery), members and data, AI drafts assistant (several states), organization picker, organization workspace shell, UI-kit overlays (alert dialog, menu with submenu, tabs and date field, command palette) and the Next-served homepage, workspace and feature-off pages.

**Result: 0 axe violations** at the end. Suites also reported: 196 scans in total, token contrast failures: none.

Violations found and fixed in the canonical sources (`apps/web/workbench`; synced with `node scripts/sync-workbench.mjs`, generated assets not edited):

| # | Finding | Fix |
| --- | --- | --- |
| 1 | `aria-required-children` (critical): the toast container was `<ol role="list">` whose children carry `role=status`/`alert` (all screens) | Container and toast are plain `div`s; each toast keeps its live-region role |
| 2 | Contrast: light-theme accent `#0b7a66` was 4.37:1 on tinted surfaces; light `--k-faint` `#66788f` reached 3.66:1; dark `--k-faint` `#7f92ad` reached 4.41:1 on the raised surface | `#0a735f`, `#556780`, `#8394ad` (all at or above 4.5:1 on every surface token; checked by `tests/token_contrast.py`) |
| 3 | `label-content-name-mismatch` (2.5.3): brand links (visible "NNAVYIX" vs name "Navyix home") and the search trigger (visible "Search Ctrl K" vs name) | The brand mark letter and the shortcut hint are CSS-generated content, so visible labels match the accessible names |
| 4 | `target-size` (2.5.8): connected hamburger button squeezed to 18 px, breadcrumb "Workspace" button 20 px tall, skip links 17 px tall | Minimum sizes (`min-width:40px`, `min-height:24px`, `min-height:32px`) |
| 5 | `scrollable-region-focusable` (2.1.1): a scrollable drawer body with nothing focusable (raw record view) | The drawer body becomes a labelled, focusable region when it scrolls |

Real product bugs found while doing this (A and C have regression checks; B is covered only by the axe target-size scan and a manual 360 px screenshot):

| # | Bug | Evidence and fix |
| --- | --- | --- |
| A | **A `hidden` attribute was defeated by `.btn { display:inline-flex }`.** While a save awaited a retry (unconfirmed save), the original "Save" button stayed visible beside "Retry same save", which allows a second, different submission. It was invisible to the offline connected suite until the real CSS was applied. | `ui-kit.css` now has `[hidden]{display:none!important}`. Regression check added to `tests/ui_kit_browser.py` ("hidden attribute is not defeated by .btn display rule"); verified to fail without the rule and pass with it, on all three engines. |
| B | **Connected workbench top bar overflowed at 360 px**: the search, theme, account, organization and sign-out controls were clipped at the right edge and the breadcrumb was overlapped. | `connected.css` wraps the bar at narrow widths; verified in a 360 px screenshot and by the axe target-size results. |
| C | **Skip links did nothing.** `href="#content"` cannot resolve inside a shadow root, so keyboard users could not skip navigation (WCAG 2.4.1). The same applied to in-page citation links. | The UI kit resolves in-page fragments inside the shadow root and moves focus. `tests/accessibility_keyboard.py` asserts focus lands in the main content; it failed before the fix. |

### What the automated audit does not establish

- **`incomplete` results needing a human: 3255 `color-contrast` nodes.** axe cannot determine the background when text sits over gradients, overlays, partially obscured elements or pseudo-elements; the dominant reason (2636 of 3127 nodes in an earlier pass) is "background gradient". The token check mitigates but does not replace a visual contrast review.
- **Excluded harness artifacts (85 flagged nodes, listed by the audit and never silently dropped):** harness page elements outside the product component (56), UI-kit harness tab panels without an inherited text colour (8), black foreground measured behind an open modal backdrop (12), and the presentation-stub superclass in the organization-workspace harness that has no theme handling (9). They are measurement artifacts of the offline harnesses, listed under `harnessArtifactsExcluded` in the JSON.
- The harness documents are bare, so the helper supplies `lang`, a title and a body colour for them; the real pages (Next-served) were scanned unmodified and carry their own.
- **Not done:** screen-reader testing of any kind (NVDA, JAWS, VoiceOver, TalkBack), zoom/reflow at 200–400%, text spacing, forced-colours, voice control, switch access, real touch devices, cognitive/content review, PDF/export accessibility, and an expert WCAG conformance evaluation. Automated rules cover only part of WCAG.

### Scripted keyboard and reduced-motion checks

Command: `NAVYIX_BROWSER_ENGINE=<engine> python tests/accessibility_keyboard.py` on the real local workbench (exact source and CSS). **16 of 16 checks pass on Chromium, Firefox and WebKit**: animation exists without a preference (sanity), the in-app "Reduce motion" preference and `prefers-reduced-motion: reduce` each remove all animation and transitions, the skip link is the first Tab stop and moves focus to the main content, Tab reaches every visible control with a visible focus indicator on every stop, a modal dialog never lets Tab/Shift+Tab reach background content (focus may pass to browser UI) and Escape closes it and restores focus to the opener, Ctrl+K opens the command palette with arrow-key selection and Escape, `?` opens shortcut help, no page errors. On WebKit the skip-link-first and link-tab assertions are relaxed by design (links are not in the default Tab order there). Menus with arrow keys, tabs and the date picker are covered by `tests/ui_kit_browser.py` on all three engines.

## 4. Backup/restore drill

Command: `node scripts/restore-drill.mjs --run --report test-results/g6-restore-drill-20261114.json` (exit 0, status `requested-checks-passed`, both containers removed; a no-flag run is a read-only preflight; existing report paths are refused).

What it does: disposable PostgreSQL 17 source container (loopback publish, per-run random credentials, `--pull never`) with the restricted roles and **all 9 migrations**; two organizations bootstrapped through `apps/api/scripts/bootstrap-organization.mjs`, 20 workflow commands (requirements, reviews, design, build, test, results import, assessment) and an organization export through the real `WorkflowService`/`LifecycleService` as the restricted runtime role, plus one member through administrative SQL; `pg_dump --format=custom`; a **second fresh container** receives the Navyix roles from `pg_dumpall --roles-only --no-role-passwords` (fresh passwords), then `pg_restore --exit-on-error`; then verification.

| Measure | Result |
| --- | --- |
| Source data | 29 tables (including `_prisma_migrations`), 84 rows in 10 tables; 19 tables were empty (sessions, AI, invitation and lifecycle-request tables, evidence, requirement versions, etc. — listed in the report); 9 migrations |
| Dump | 213.7 KiB (218,875 bytes), custom format, compression 6 |
| Timings (this machine, ms) | source setup 5267 (includes container start and migrations), dump 309, copy out 151, target setup 2304, copy in 173, **restore 445**, target snapshot 827, **verification 380** |
| Schema and `_prisma_migrations` equal | yes (normalised `pg_dump --schema-only` hash, plus catalog comparison of tables, policies, function definitions, owners, ACLs, roles) |
| Row counts per table equal | yes (29 tables, 84 rows) |
| Content checksum per table equal | yes (`md5` of ordered row text for all 29 tables) |
| Forced RLS | still enabled on all 26 tables that had it; no PUBLIC execute on the `SECURITY DEFINER` executors; `navyix_app` non-super, non-BYPASSRLS, member of `navyix_runtime`; executor functions present |
| `assertRuntime()` on the restored database | passes for all 7 repositories (workflow, team, invitations, lifecycle, AI, organization directory, evidence journal) |
| Restored-database checks (13 of 13 pass, including the 7 `assertRuntime` calls above) | no rows without tenant context, `row_security=off` refused, organization A reads its 2 projects, cannot read organization B's, an ordinary write succeeds |
| Negative control | a one-character change to one restored row **was detected** by the content checksum |

Findings: (1) the first restore attempt **failed** (`role "navyix_ai_executor" does not exist`): the four executor roles are created by migrations at cluster level and are not in `roles.sql`, so a per-database dump alone does not restore; the role dump step is now part of the drill and the runbook. (2) Two benign re-renderings after restore are normalised and documented: owner-only table ACLs become `NULL`, and nested `AND` chains in `CHECK` constraints are re-parenthesised; the comparison treats only those two cases as equal.
Limits: 213.7 KiB synthetic data on a tmpfs database says nothing about production restore time (RTO), data-loss window (RPO), backup storage, encryption, retention, PITR or a managed service.

## 5. Load baseline

Command: `node scripts/load-baseline.mjs --run --report test-results/g6-load-baseline-20261114.json` (exit 0, status `requested-checks-passed`, containers removed). Real built API (`apps/api/dist/main.js`, all feature flags on except GitHub, as in the connected lab), real PostgreSQL 17 (1 CPU, 768 MB, tmpfs), real Keycloak 26.4 and a **real access token** through authorization code + PKCE; no authentication bypass. Dependency-free Node load generator with keep-alive connections. 8-second phases at concurrency 1, 4 and 16 after a 30-request warm-up; one organization, 17 projects (3 requirements, a build and a test each) created through the API; one owner identity.

| Workload | Conc. | Requests | OK | 409 | Other errors | OK req/s | p50 ms | p95 ms | p99 ms | Client retries | DB conns (max) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| read, project list | 1 | 339 | 339 | 0 | 0 | 41.92 | 21.73 | 35.48 | 40.15 | 0 | 1 |
| read, project list | 4 | 747 | 747 | 0 | 0 | 89.32 | 35.03 | 78.06 | 93.22 | 0 | 4 |
| read, project list | 16 | 373 | 373 | 0 | 0 | 40.28 | 305.76 | 598.80 | 700.54 | 0 | 16 |
| read, readiness assessment | 1 | 586 | 586 | 0 | 0 | 65.07 | 11.93 | 22.34 | 30.51 | 0 | 16 |
| read, readiness assessment | 4 | 1456 | 1456 | 0 | 0 | 178.79 | 20.23 | 33.24 | 41.62 | 0 | 16 |
| read, readiness assessment | 16 | 1804 | 1804 | 0 | 0 | 203.63 | 69.11 | 101.57 | 116.96 | 0 | 16 |
| write, own project, no retry | 1 | 255 | 255 | 0 | 0 | 30.86 | 26.96 | 58.71 | 67.28 | 0 | 16 |
| write, own project, no retry | 4 | 562 | 461 | 101 | 0 | 53.25 | 49.96 | 72.84 | 107.69 | 0 | 16 |
| write, own project, no retry | 16 | 628 | 410 | 218 | 0 | 44.36 | 159.79 | 268.06 | 413.93 | 0 | 16 |
| write, own project, same-key retry (max 5) | 1 | 325 | 325 | 0 | 0 | 36.75 | 21.81 | 39.73 | 54.79 | 0 | 16 |
| write, own project, same-key retry (max 5) | 4 | 576 | 576 | 0 | 0 | 64.84 | 53.27 | 89.66 | 134.09 | 35 | 16 |
| write, own project, same-key retry (max 5) | 16 | 621 | 621 | 0 | 0 | 68.65 | 166.29 | 436.11 | 737.02 | 189 | 16 |
| write, ONE shared project (contended) | 1 | 190 | 190 | 0 | 0 | 21.57 | 41.44 | 64.03 | 78.13 | 0 | 16 |
| write, ONE shared project (contended) | 4 | 534 | 165 | 369 | 0 | 18.79 | 37.54 | 66.12 | 75.12 | 0 | 16 |
| write, ONE shared project (contended) | 16 | 815 | 63 | 752 | 0 | 7.34 | 90.58 | 165.50 | 199.55 | 0 | 16 |

Reading it: writes are `requirement.update` commands with an expected revision; "409" counts both `CONFLICT` (a retryable serializable-transaction conflict) and, on the shared project, `REVISION_CONFLICT` (a stale edit; 120 and 248 of the shared-project conflicts). There were **no 4xx/5xx errors other than 409 and no network errors** in any phase. The database connection column is the number of PostgreSQL client backends sampled once per second; it includes the API's idle pooled connections that persist from earlier phases (the first row is the only clean one), so it is an upper bound per phase, not a per-workload cost.

Findings from the baseline: (1) **all workflow transactions are `Serializable`**, and four concurrent writers on *different* projects of the same organization already saw 101 of 562 requests (18%) end in `409 CONFLICT`, rising to 218 of 628 (35%) at 16; with the documented same-idempotency-key retry (max 5) every request eventually succeeded (35 and 189 retries). Expected write concurrency per organization is therefore a pilot design input, and the web client's behaviour under such conflicts was not measured. (2) The project-list endpoint degraded sharply at 16 in-flight requests (p95 599 ms versus 78 ms at 4) while the readiness read scaled; the cause was not investigated.

**These are single-developer-machine numbers from 8-second phases, each run once (so noisy), with the load generator, API, Keycloak and PostgreSQL competing for one machine. They are targets and observations, not guarantees, and not a capacity claim.** One identity and one organization, no think time (concurrency is requests in flight, not users), no webhook burst, no AI calls, no uploads, no large (up to the 3 MB limit) projects. The pilot targets in `docs/TEST_STRATEGY.md` (150 active users, 50 normal RPS, 500 webhook events per minute) remain **unmeasured**; no k6 or representative-environment test was run.

## 6. Operating documents

Written and checked against the code, **not rehearsed**: `docs/runbooks/README.md`, `deployment-and-rollback.md`, `backup-restore.md` (drilled locally, see section 4), `secrets-and-key-rotation.md`, `incident-response.md`, `monitoring-and-alerts.md`, `data-retention-and-deletion.md`, `support-ownership.md` (every owner field blank on purpose) and `docs/PILOT_ACCEPTANCE_CHECKLIST.md` (every G6 item labelled executed locally / requires real environment / requires owner decision). Commands, flags, environment variables, endpoints (`/v1/health`, `/v1/health/ready`) and event names (`INTERNAL_ERROR`, `AI_SERVICE_ERROR`, `INVITATION_SERVICE_ERROR`, `LIFECYCLE_SERVICE_ERROR`, `DIRECTORY_UNAVAILABLE`, `NAVYIX_BROWSER_STARTUP_FAILED`, `NAVYIX_BROWSER_REQUEST_FAILED`, `NAVYIX_SESSION_POOL_ERROR`) were verified in the repository.

## 7. NOT executed / NOT proven

- G6 acceptance; release-candidate digest; release/deployment approval; any deployment, registry, orchestration or rollback in any environment.
- Real devices and browsers: Edge, real Safari, iOS Safari, Android Chrome, touch, 200–400% zoom, text spacing, forced colours; real-origin (connected) runs on Firefox or WebKit.
- Screen-reader and other assistive-technology testing; expert WCAG 2.2 AA conformance review; human review of the 3255 `incomplete` contrast nodes.
- Agreed load profile, k6, representative-environment load, capacity, operating budget, webhook burst, multi-tenant mix, large projects, soak/endurance.
- Restore of production-sized data, RTO/RPO, backup storage/encryption/retention, PITR, managed-database snapshots.
- Secret and key rotation rehearsals, secret manager integration, alert configuration, on-call, incident/tabletop exercises, rollback with a newer schema.
- Independent security review or penetration test; triage of security findings by a named owner.
- Retention/deletion decisions per customer agreement, legal requirements, member-level erasure (not implemented).
- Named pilot support owner and every other field in `docs/runbooks/support-ownership.md`.

## Files changed or added (working tree, uncommitted)

Product (canonical sources only): `apps/web/workbench/{ui-kit.css, ui-kit.mjs, screen.css, screen.mjs, workbench.css, connected.css, app.mjs, connected.mjs}`.
Dev dependency: `package.json`, `pnpm-lock.yaml` (`axe-core`).
Tests and tooling: `tests/browser_path.py`, `tests/run_browser_matrix.py`, `tests/a11y.py`, `tests/accessibility_audit.py`, `tests/accessibility_keyboard.py`, `tests/token_contrast.py`, the 12 browser suites (engine helper and scan hooks; two harness-timing fixes), `scripts/restore-drill.mjs`, `scripts/load-baseline.mjs`, `scripts/lib/{restore-drill, restore-drill-child, load-baseline}.mjs`, `scripts/test/{restore-drill, load-baseline}.test.mjs`.
Docs: this record, `docs/PILOT_ACCEPTANCE_CHECKLIST.md`, `docs/runbooks/*`, `README.md` pointers, `docs/UX_SYSTEM.md` verification note. `docs/PROJECT_STATUS.md` was not edited. `apps/web/next-env.d.ts` was already modified before this work and was left alone. Security headers, RBAC and the readiness rules in `packages/workflow` are unchanged.
