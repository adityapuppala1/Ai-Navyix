# Changelog

All notable changes to Navyix are listed here, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) with one addition: every version has a **Not proven** list, so planned, mock-only or unexecuted work is never read as accepted.

Versions below 1.0.0 are pre-release: no delivery gate (G1-G6) is accepted for production. Generated from `apps/web/workbench/releases.mjs` by `node scripts/release-notes.mjs`; do not edit by hand. No git tags are created.

## [0.9.0] - 2026-11-14

**Guided tour, release notes and one-click install.** Onboarding, versioning and installation for the first demo. Still a pre-1.0 release: no delivery gate is accepted for production.

### Changed

- A guided tour for the local workbench and every connected screen. It explains what each page and tab is and how it is used, with wording that follows your role. Restart it any time from the profile menu.
- What’s new and release notes inside the app, with the version shown in the profile menu and a dot when there is something you have not read.
- One-click install for Windows, macOS and Linux (install.cmd, install.ps1, install.sh): detect what is missing, say what will be installed and from where, install Node, then set up and start. Supports --dry-run and --yes.
- The launcher’s doctor command now diagnoses and fixes the common local failures it can fix safely, and prints the exact next command for the rest.
- Bring-your-own-key AI providers (14 adapters), one usage record per run with cost estimates, and separate keys for sealing and idempotency.
- One design standard across every screen: spacing, type, colour and motion tokens, one primary action per screen, single-line page titles.

### Not proven

- Pre-1.0: none of the six delivery gates is accepted for production.
- No real AI provider and no real CI provider has been called. AI drafts and CI evidence come from fake lab sources.
- No real Safari, iPhone, Android device or screen reader has been used. Browser checks are automated (Chromium, Firefox and WebKit through Playwright, axe-core, scripted keyboard tests).
- The installers were run for real only where the README says so. macOS was not run; its steps are unit-tested.
- The tour only explains. It never grants, implies or bypasses a permission; access is decided by the server.

## [0.4.0] - 2026-11-14

**Approved-source AI, signed CI evidence, accessibility checks.** Opt-in AI drafts and signed CI evidence, both tested against fake sources, plus the first cross-browser and accessibility evidence.

### Changed

- Approved-source AI assist: owner approvals, guarded runs, cited drafts, budgets. Output is always a draft for a person to accept, edit or reject.
- Signed CI evidence ingestion with provenance and exact build and test association, shown in readiness. Fake lab source only.
- Customer lifecycle remainders: ownership transfer, member restore, single-member erasure requests with a dry-run-by-default operator script.
- Bounded same-key retry for transient write conflicts; stale revisions are never retried and are shown to you.
- Three-engine browser matrix, axe-core WCAG 2.2 AA scans, keyboard and contrast checks, a backup and restore drill, and a local load baseline.

### Not proven

- AI runs used a deterministic fake provider; CI evidence came from a fake lab source and is never marked independently verified.
- G5 and G6 are not accepted. The drill and baseline ran on synthetic data on one developer machine.
- Automated accessibility scans do not replace a screen reader or a manual WCAG review.

## [0.3.0] - 2026-11-13

**Launcher, UI kit and connected lab.** A one-command local launcher, the shared UI kit and the first real identity-provider journey.

### Changed

- Local launcher: setup, start, stop, status, restart and doctor, with a single-instance guard and free-port fallback.
- Native shared UI kit: app shell, command palette, toasts, dialogs, drawers, searchable and sortable tables.
- Connected acceptance lab against a disposable Keycloak and PostgreSQL with two organizations and four roles.
- Customer lifecycle: suspend or remove members, usage view, owner-only audited export, deletion requests.
- Dependency overrides and NestJS 11: the production audit went from 25 findings to 0.

### Not proven

- The connected lab is disposable and local; it is not a production deployment or a penetration test.
- Real providers such as Cognito were not exercised.

## [0.2.0] - 2026-11-12

**Connected workspace.** The workbench can run against server storage behind a browser session.

### Changed

- Browser sessions and tenant-scoped server storage for the Design, Build, Test, Readiness workflow.
- Project team access, organization selection and verified-recipient invitations.
- Read-only GitHub run evidence inspector and saved observation history.

### Not proven

- Opt-in server features, off by default. Evidence from GitHub is an observation, not proof of test coverage.
- No production identity provider was connected at this point.

## [0.1.0] - 2026-11-11

**Foundation.** The multi-tenant skeleton and the local readiness workflow.

### Changed

- Fail-closed authorization policy with tests.
- Local Design, Build, Test, Readiness workbench: requirements, design records, builds, imported test results and a readiness assessment.

### Not proven

- The local workbench stores data in the browser only. It is not a tenant security boundary.
