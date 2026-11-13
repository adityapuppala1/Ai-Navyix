# Pilot acceptance checklist (G6 — controlled customer pilot)

**G6 is NOT accepted.** This checklist maps every item in the G6 definition and exit evidence (`docs/DELIVERY_PLAN.md`) to what has been done. It records only what was
executed; an item is "executed locally" only for the scope stated, and local evidence is never a substitute for a real environment, a named owner or an approval.

Legend: **EXECUTED LOCALLY** (command and result in [`G6_LOCAL_EVIDENCE_2026-11-14.md`](G6_LOCAL_EVIDENCE_2026-11-14.md), partial scope stated) ·
**REQUIRES REAL ENVIRONMENT** (needs a deployed, representative environment or real devices/assistive technology) · **REQUIRES OWNER DECISION** (a named person must decide or sign).
An item can carry two labels when part of it was done locally.

## G6 scope items

| # | G6 item | Status | Evidence / what is missing |
| --- | --- | --- | --- |
| 1 | Browser coverage (Chromium, Firefox, WebKit) | **EXECUTED LOCALLY** (offline component suites, desktop engines) + **REQUIRES REAL ENVIRONMENT** | `python tests/run_browser_matrix.py`: 12 suites x 3 engines, table in the evidence record. Missing: real-origin runs on Firefox/WebKit (the connected lab is Chromium only), Edge, real Safari, iOS Safari, Android Chrome and other physical devices; WebKit here is Playwright's engine, not Safari. |
| 2 | Device coverage (mobile, tablet, touch) | **REQUIRES REAL ENVIRONMENT** | Only emulated 360px and 1440px viewports were exercised. No touch hardware, no mobile OS browsers, no 200% zoom or text-size testing. |
| 3 | Keyboard review | **EXECUTED LOCALLY** (automated) + **REQUIRES REAL ENVIRONMENT** | `python tests/accessibility_keyboard.py` on the three engines (skip link, tab order, focus visibility, dialog trap/restore, Escape, command palette, shortcut help). A real bug (inert skip links inside shadow DOM) was found and fixed. Missing: a human keyboard-only pass of every connected screen. |
| 4 | Screen-reader review | **REQUIRES REAL ENVIRONMENT** | No screen reader (NVDA, JAWS, VoiceOver, TalkBack) was used. Automated axe-core rules cannot establish that the experience is usable. A person with the assistive technologies must test and record results. |
| 5 | Reduced-motion review | **EXECUTED LOCALLY** | `prefers-reduced-motion: reduce` and the in-app "Reduce motion" preference both disable all animation and transitions on the local workbench (keyboard script). Missing: review of the connected and feature screens under the OS setting on real devices. |
| 6 | WCAG 2.2 AA conformance | **EXECUTED LOCALLY** (automated subset) + **REQUIRES OWNER DECISION** | `python tests/accessibility_audit.py` (axe-core, 360/1440 px, light/dark) plus a design-token contrast check; results and remaining items in the evidence record. Automated rules cover a minority of WCAG; conformance needs expert review and a decision on the accepted limitations (for example text over gradients, listed as "needs review"). |
| 7 | Agreed load tests | **EXECUTED LOCALLY** (baseline only) + **REQUIRES OWNER DECISION** | `node scripts/load-baseline.mjs --run`: single-machine, seconds-long phases, one tenant. The pilot load profile (users, requests/second, webhook burst) has not been agreed, so the "agreed load test" is not done. |
| 8 | Measured capacity and operating budget | **REQUIRES REAL ENVIRONMENT** + **REQUIRES OWNER DECISION** | No capacity was measured on representative infrastructure; no budget exists in this repository. The local numbers are explicitly not a capacity claim. |
| 9 | Backup/restore drills | **EXECUTED LOCALLY** + **REQUIRES REAL ENVIRONMENT** | `node scripts/restore-drill.mjs --run` (procedure and integrity checks on disposable PostgreSQL; found that per-database dumps lack the executor roles). Missing: a drill against the real database service with real backups, measured RTO/RPO, backup encryption/retention, PITR. |
| 10 | Secrets and key rotation | **REQUIRES REAL ENVIRONMENT** + **REQUIRES OWNER DECISION** | Procedures in [`runbooks/secrets-and-key-rotation.md`](runbooks/secrets-and-key-rotation.md) from code behaviour. No rotation was rehearsed; secret manager, rotation cadence and owners are undecided. |
| 11 | Retention and deletion | **REQUIRES OWNER DECISION** (+ earlier lab evidence) | Procedure in [`runbooks/data-retention-and-deletion.md`](runbooks/data-retention-and-deletion.md) and `DATA_LIFECYCLE.md`. Retention periods, backup expiry and legal requirements need decisions; member-level erasure is not implemented. |
| 12 | Alerts | **REQUIRES REAL ENVIRONMENT** | [`runbooks/monitoring-and-alerts.md`](runbooks/monitoring-and-alerts.md) lists real endpoints and event names; no monitoring system exists or was configured; thresholds are unagreed. |
| 13 | Support ownership | **REQUIRES OWNER DECISION** | [`runbooks/support-ownership.md`](runbooks/support-ownership.md) has every owner field blank. |
| 14 | Incident / runbook exercises | **REQUIRES REAL ENVIRONMENT** + **REQUIRES OWNER DECISION** | [`runbooks/incident-response.md`](runbooks/incident-response.md) is a draft. No tabletop or live exercise has been held. |
| 15 | Rollback without destructive data reversal | **REQUIRES REAL ENVIRONMENT** | The policy is written in [`runbooks/deployment-and-rollback.md`](runbooks/deployment-and-rollback.md). No rollback was performed, and previous-build/newer-schema compatibility was not tested. |
| 16 | Explicit release / deployment approval | **REQUIRES OWNER DECISION** | Not requested and not given. Nothing was deployed. |

## G6 exit evidence

| Exit item | Status | Evidence / what is missing |
| --- | --- | --- |
| Release-candidate digest | **REQUIRES REAL ENVIRONMENT** | The commit SHA and lockfile exist locally; no image was pushed or digested from a registry and no candidate was cut. |
| Acceptance checklist with real evidence | **PARTIAL** | This file plus the evidence record. "Real" evidence means a real environment; local labs are scoped as such. |
| Security findings triaged | **REQUIRES OWNER DECISION** | No independent security review or penetration test was run in this work. `pnpm audit --prod` result is in the evidence record. Earlier internal reviews are in `docs/SECURITY.md`. Findings need a triage owner and an independent reviewer. |
| Measured restore outcomes | **EXECUTED LOCALLY** (synthetic, small) | Timings and sizes in the evidence record; not representative of production data. |
| Measured load outcomes | **EXECUTED LOCALLY** (single machine) | Throughput, latency percentiles, error/conflict rates, connection counts in the evidence record; not a capacity measurement. |
| Named pilot support owner | **REQUIRES OWNER DECISION** | Blank in the template. |
| Production flags remain off | **HOLDS** | All feature flags default to `false`; nothing in this work enabled any flag outside disposable local labs. |

## Findings to triage from this work

1. **Serialization conflicts under concurrent writes (performance, not correctness).** All workflow transactions run at `Serializable` isolation. In the local baseline, four concurrent writers on
   *different* projects of the same organization saw a large share of `409 CONFLICT` (retryable) responses; with same-key client retries the effective success rate recovered. The product's own retry
   guidance applies, but the web client's behaviour under such contention was not measured, and the pilot's expected write concurrency per organization needs an owner decision. See the evidence record for numbers.
2. **Cluster roles are outside a database dump.** The four executor roles are created by migrations at the cluster level and are not in `roles.sql`; a restore needs the role dump (documented).
3. **Accessibility items still needing human review**: text over gradients/overlays flagged "incomplete" by axe-core, and everything a screen reader would reveal.

## Sign-off (blank)

| Gate decision | Name | Date |
| --- | --- | --- |
| G6 accepted / rejected | | |
