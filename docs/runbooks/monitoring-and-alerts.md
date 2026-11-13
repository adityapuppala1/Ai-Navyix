# Monitoring and alerts to configure

Status: a **specification of what to wire up**. This repository contains no metrics, tracing, log shipping or alerting system. Every signal below
exists in the code (names were checked); thresholds are proposals for the pilot owner to agree, not measured values.

## Health endpoints

| Endpoint | Meaning | Healthy | Alert when |
| --- | --- | --- | --- |
| `GET /v1/health` (API) | Process is up; `mode` is `workflow-development` or `foundation` (business APIs disabled) | `200` `{"status":"ok","service":"navyix-api",...}` | Non-200 for 2 consecutive minutes, or `mode` is `foundation` where business APIs should be on |
| `GET /v1/health/ready` (API) | Database reachable (`SELECT 1`) and business APIs enabled | `200` `{"status":"development-enabled",...}` | `503` with `database-unavailable` (database/credential problem) or `workflow-disabled` (flag or startup misconfiguration) |
| `GET /workspace` (web) | The Next server renders (used by the connected lab as its web readiness probe) | `200` | Non-200 |
| `GET /api/browser/session` (web) | Session boundary responds. Without a session it answers with a sign-in error (the handler uses `SIGN_IN_REQUIRED`/`SESSION_EXPIRED` codes), which is **healthy** | any non-`5xx` answer | `5xx` or timeouts |

The API readiness payload still says `productionValidated: false`. Do not change that message to satisfy a monitor; it is a statement about the gate.

## Events the code emits

Handlers pass **redacted** events to `onError`, and the API writes them as one JSON line to standard error (`console.error(JSON.stringify(event))` in `apps/api/src/main.ts`).
They never contain SQL, tokens, record text, member data, prompts or drafts, only a code and a request ID that also appears in the `X-Request-Id` response header.

| Event / code | Source | Meaning | Suggested alert |
| --- | --- | --- | --- |
| `{"code":"INTERNAL_ERROR","requestId":...}` | Workflow, team, evidence-journal handlers | Unhandled error on a request (`500`) | Any in 5 minutes: ticket. More than 5 in 5 minutes: page |
| `AI_SERVICE_ERROR` | AI handler | Unexpected failure in the AI path | Ticket; page if sustained |
| `INVITATION_SERVICE_ERROR` | Invitation handler | Unexpected failure creating/accepting invitations | Ticket |
| `LIFECYCLE_SERVICE_ERROR` | Lifecycle handler | Unexpected failure in member/export/deletion requests | Page (customer-data operations) |
| `DIRECTORY_UNAVAILABLE` | Organization directory handler | Directory lookups failing (users cannot pick an organization) | Ticket; page if sustained |
| `Navyix API startup failed. Check database role/migrations and OIDC settings ...` | API startup | API exited at boot (role, migration, OIDC or flag problem) | Page: a deploy or rotation broke it |
| `NAVYIX_BROWSER_STARTUP_FAILED` | Web session boundary | Web could not initialise the boundary (configuration) | Page |
| `NAVYIX_BROWSER_REQUEST_FAILED` | Web session boundary | A browser-boundary request failed unexpectedly | Ticket; page if sustained |
| `NAVYIX_SESSION_POOL_ERROR` | Web (`apps/web/lib/browser.ts`) | The session database pool reported an error | Page (usually credentials or database availability) |

HTTP signals worth tracking from the reverse proxy or API gateway (status codes the code returns): rate of `5xx`; rate of `401` (identity provider or key rotation problem when
it jumps); `403` and `404` on organization routes (probing; a sudden rise of cross-organization `404`s is an IDOR indicator); `409` (`CONFLICT` is retryable serialization contention,
see the load baseline; `REVISION_CONFLICT` is a stale edit); `429 INVITATION_BACKOFF`; and `413`.

## Audit events to review (database, not alerts)

`AuditEvent.action` values written by the code include `organization.bootstrap`, `organization.member.provisioned`, `organization.member.suspend`, `organization.member.reactivate`,
`organization.member.remove`, `organization.export` and `project.create` plus the workflow command types. Review in a database query, for example by action and organization over a day.
Suggested review alerts: any `organization.export`, any `organization.member.remove`, any deletion request, and any `organization.bootstrap` outside a planned change.
(`docs/DATA_LIFECYCLE.md` lists the lifecycle actions and the deletion request procedure.)

## Platform signals to add (not provided here)

Database: connection count versus the pool, replication/backup job success, disk, long transactions, lock waits and serialization-failure rate. Host: CPU, memory, restarts.
Identity provider: login failures and availability. Backups: last successful backup age and the last **restore** drill age. TLS: certificate expiry. Dependencies: provider
(`ANTHROPIC_API_KEY`) error rates if AI is enabled.

## Proposed starting thresholds (to be agreed, then measured)

These are placeholders for the owner to confirm after real measurements; they are **not** results of any test: `/v1/health/ready` failing for 2 minutes pages; five `INTERNAL_ERROR`s in five minutes pages; 5xx above 1% of requests over
10 minutes pages; p95 latency alert levels are left blank until measured in a representative environment (the local baseline, `docs/G6_LOCAL_EVIDENCE_2026-11-14.md`, is a single-machine number).

## Not verified here

Everything on this page was written from code. No alert was configured, fired or acknowledged; no dashboard exists; log retention, access control and the on-call route are undefined (see
[support-ownership.md](support-ownership.md)).
