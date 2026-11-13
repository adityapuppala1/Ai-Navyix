# Navyix project status

Updated: 13 November 2026, 20:20 IST. Work is now done locally on `main` (previously directly from GitHub).
This file is the running tracker: what is done, how long it took, what is next and a labelled estimate for it.
It records executed evidence only. Estimates are estimates, not commitments. Sequencing stays in
[DELIVERY_PLAN.md](DELIVERY_PLAN.md).

## Scoreboard

| Measure | Value |
| --- | --- |
| Delivery gates fully accepted (G1–G6) | **0 of 6** |
| Gates with executed partial evidence | G1 (build), G2 (database + JOSE) |
| Local-session tasks completed (list below) | **12 of 14** |
| Ordinary regression suite | 1059 passed, 0 failed, 8 skipped (integration) — `node scripts/test-workspace.mjs` |
| Strict lab, disposable PostgreSQL | Migrations + real JOSE + two-organization acceptance **passed**; the lab's final "full build/lint/regression" step **failed on lint** (see Blockers) |

No gate is marked accepted: G1's exit evidence needs lint green, a committed lockfile, a clean frozen reinstall,
audit triage and image inspection. G2's strict run is not green until its final gate step passes.

## Completed in this local session (13 Nov 2026, ~19:45–20:20 IST, about 35 minutes)

| # | Task | Evidence |
| --- | --- | --- |
| 1 | Knowledge graph of the codebase (`graphify-out/`, git-ignored) | 1253 nodes, 2247 edges |
| 2 | One-click launcher: `setup`/`start`/`stop`/`status`/`restart`/`doctor` (`scripts/navyix.mjs`, `.cmd`, `.sh`) | Run end to end on Windows |
| 3 | Single-instance guard, free-port fallback, log-driven auto-fix retries | Second start refused; web moved 3000→3001 |
| 4 | Root-caused "application fails to load" (two causes, below) | Reproduced and fixed; `/`, `/workspace`, `/workspace/team` return 200, browser renders |
| 5 | Prisma 6.19 CLI resolution fix in `apps/api/scripts/prisma.mjs` | `db:generate`, `db:validate` pass |
| 6 | Same fix in the acceptance lab and `verify-workspace.mjs` prerequisite checks | Lab unit tests 63/63; script tests 123/123 |
| 7 | Dependencies resolved; genuine `pnpm-lock.yaml` generated | 741 packages, 1m51s cold install (not yet committed) |
| 8 | Typecheck (policy, api, web) | Pass |
| 9 | Production builds (policy, api, Next web) | Pass |
| 10 | Docker images build from the lockfile | `navyix-api:local` 1.68 GB, `navyix-web:local` 1.81 GB |
| 11 | Disposable-database lab: schema valid, client generated, migrations applied, real JOSE + two-organization PostgreSQL acceptance | Step exit 0; container and volumes removed |
| 12 | README one-click section, multi-OS line-ending rules (`.gitattributes`) and this tracker | Docs/config |
| — | *Open:* lint green (blocked, see below) | Not done |
| — | *Open:* commit lockfile and verify clean frozen reinstall | Not done |

## Why the application failed to load

1. **Port 3000 is not Navyix on this machine.** Docker Desktop publishes another project's container
   (`ai-project-aegis-web-1`) on `127.0.0.1:3000`, so `localhost:3000` showed a different app. The launcher now
   detects busy ports and prints the real URL (this run: `http://127.0.0.1:3001`).
2. **A production build breaks the dev server.** After `pnpm build`, `apps/web/.next` holds production output and
   `next dev` answered every page with HTTP 500. The launcher now removes a production `.next` before starting dev.
3. Separately, Prisma 6.19 made `require.resolve('prisma')` fail, which broke `db:generate` and the lab (fixed).

## Blockers needing a decision

- **Lint (G1, and the lab's final step).** `apps/web` lint reports 1 warning and 1 error:
  `eslint.config.mjs` exports an anonymous array (`import/no-anonymous-default-export`, with `--max-warnings=0`), and
  Next regenerates `next-env.d.ts` with a triple-slash reference the rule rejects. The correct fix is a two-line
  change to `apps/web/eslint.config.mjs` (name the array; ignore the Next-generated `next-env.d.ts`). A repository
  hook refuses edits to ESLint configs, so this change needs the owner to approve it or apply it.
- **Docker Desktop publishes ports 3000, 8000 and 8443 for another project.** Navyix avoids them automatically.

## Next tasks, in order, with labelled estimates

Estimates assume one engineer with AI assistance, working from this machine, and exclude waiting on external
approvals. Earlier increments landed at roughly 1–2 hours each (see `git log`).

| Next | What | Estimate |
| --- | --- | --- |
| 1 | Approve/apply the lint fix; re-run lint, full lab gate | 10–15 min |
| 2 | Commit lockfile + changes on `main` (no push without approval); clean-directory frozen reinstall; `pnpm audit` triage; inspect Docker images for secret exclusion; record G1 exit evidence | 1–2 h |
| 3 | Re-run strict lab to a fully green report (G2) | 30 min after lint is fixed |
| 4 | G3: rendered two-organization journey with a real OIDC development provider. Needs a provider decision and test accounts | 1–2 days, mostly provider setup |
| 5 | G4/G5/G6 as in DELIVERY_PLAN (invitation code exists but is unaccepted; AI, load/restore drills, pilot) | Do not estimate until G1–G3 expose the backlog |

## How to keep this current

After each task: update the scoreboard, move the task to Completed with its evidence and duration, and refresh the
Next table. Never mark a gate accepted without its listed exit evidence.
