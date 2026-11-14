/**
 * Single source of truth for Navyix release notes. Rendered in the app ("What's new"), and turned into
 * CHANGELOG.md and docs/releases/v<version>.md by `node scripts/release-notes.mjs` (a test fails when they drift).
 * Entries are newest first. Versions below 1.0.0 mean no delivery gate (G1-G6) is accepted for production.
 * Built from git history and docs/PROJECT_STATUS.md. Each entry lists what changed and, separately, what is NOT proven.
 * Never describe mock-only, local-only or unexecuted work as proven.
 */
export const APP_VERSION = '0.9.0';

export const RELEASES = [
  {
    version: '0.9.0', date: '2026-11-14', name: 'Guided tour, release notes and one-click install',
    summary: 'Onboarding, versioning and installation for the first demo. Still a pre-1.0 release: no delivery gate is accepted for production.',
    highlights: [
      'A guided tour for the local workbench and every connected screen. It explains what each page and tab is and how it is used, with wording that follows your role. Restart it any time from the profile menu.',
      'What’s new and release notes inside the app, with the version shown in the profile menu and a dot when there is something you have not read.',
      'One-click install for Windows, macOS and Linux (install.cmd, install.ps1, install.sh): detect what is missing, say what will be installed and from where, install Node, then set up and start. Supports --dry-run and --yes.',
      'The launcher’s doctor command now diagnoses and fixes the common local failures it can fix safely, and prints the exact next command for the rest.',
      'Bring-your-own-key AI providers (14 adapters), one usage record per run with cost estimates, and separate keys for sealing and idempotency.',
      'One design standard across every screen: spacing, type, colour and motion tokens, one primary action per screen, single-line page titles.'
    ],
    limits: [
      'Pre-1.0: none of the six delivery gates is accepted for production.',
      'No real AI provider and no real CI provider has been called. AI drafts and CI evidence come from fake lab sources.',
      'No real Safari, iPhone, Android device or screen reader has been used. Browser checks are automated (Chromium, Firefox and WebKit through Playwright, axe-core, scripted keyboard tests).',
      'The installers were run for real only where the README says so. macOS was not run; its steps are unit-tested.',
      'The tour only explains. It never grants, implies or bypasses a permission; access is decided by the server.'
    ]
  },
  {
    version: '0.4.0', date: '2026-11-14', name: 'Approved-source AI, signed CI evidence, accessibility checks',
    summary: 'Opt-in AI drafts and signed CI evidence, both tested against fake sources, plus the first cross-browser and accessibility evidence.',
    highlights: [
      'Approved-source AI assist: owner approvals, guarded runs, cited drafts, budgets. Output is always a draft for a person to accept, edit or reject.',
      'Signed CI evidence ingestion with provenance and exact build and test association, shown in readiness. Fake lab source only.',
      'Customer lifecycle remainders: ownership transfer, member restore, single-member erasure requests with a dry-run-by-default operator script.',
      'Bounded same-key retry for transient write conflicts; stale revisions are never retried and are shown to you.',
      'Three-engine browser matrix, axe-core WCAG 2.2 AA scans, keyboard and contrast checks, a backup and restore drill, and a local load baseline.'
    ],
    limits: [
      'AI runs used a deterministic fake provider; CI evidence came from a fake lab source and is never marked independently verified.',
      'G5 and G6 are not accepted. The drill and baseline ran on synthetic data on one developer machine.',
      'Automated accessibility scans do not replace a screen reader or a manual WCAG review.'
    ]
  },
  {
    version: '0.3.0', date: '2026-11-13', name: 'Launcher, UI kit and connected lab',
    summary: 'A one-command local launcher, the shared UI kit and the first real identity-provider journey.',
    highlights: [
      'Local launcher: setup, start, stop, status, restart and doctor, with a single-instance guard and free-port fallback.',
      'Native shared UI kit: app shell, command palette, toasts, dialogs, drawers, searchable and sortable tables.',
      'Connected acceptance lab against a disposable Keycloak and PostgreSQL with two organizations and four roles.',
      'Customer lifecycle: suspend or remove members, usage view, owner-only audited export, deletion requests.',
      'Dependency overrides and NestJS 11: the production audit went from 25 findings to 0.'
    ],
    limits: [
      'The connected lab is disposable and local; it is not a production deployment or a penetration test.',
      'Real providers such as Cognito were not exercised.'
    ]
  },
  {
    version: '0.2.0', date: '2026-11-12', name: 'Connected workspace',
    summary: 'The workbench can run against server storage behind a browser session.',
    highlights: [
      'Browser sessions and tenant-scoped server storage for the Design, Build, Test, Readiness workflow.',
      'Project team access, organization selection and verified-recipient invitations.',
      'Read-only GitHub run evidence inspector and saved observation history.'
    ],
    limits: [
      'Opt-in server features, off by default. Evidence from GitHub is an observation, not proof of test coverage.',
      'No production identity provider was connected at this point.'
    ]
  },
  {
    version: '0.1.0', date: '2026-11-11', name: 'Foundation',
    summary: 'The multi-tenant skeleton and the local readiness workflow.',
    highlights: [
      'Fail-closed authorization policy with tests.',
      'Local Design, Build, Test, Readiness workbench: requirements, design records, builds, imported test results and a readiness assessment.'
    ],
    limits: [
      'The local workbench stores data in the browser only. It is not a tenant security boundary.'
    ]
  }
];
