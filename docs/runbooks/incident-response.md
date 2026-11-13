# Incident response runbook

Status: a **draft procedure; no incident exercise has been held**. The G6 exit evidence requires an exercised runbook with named roles. The roles below are
placeholders to be filled in [support-ownership.md](support-ownership.md); this document does not name anyone.

## Severity

| Level | Definition (pilot) | Examples | First response target (to be agreed) |
| --- | --- | --- | --- |
| SEV1 | Confirmed or credibly suspected exposure of one organization's data to another, loss/corruption of customer data, secret exposure, or the service unusable for all customers | A cross-organization read succeeds; `navyix_app` found with `BYPASSRLS`; a leaked session key or database password | Immediately, 24x7 for the pilot window if that is the agreement |
| SEV2 | Major feature or one customer unusable; sustained 5xx; failed deployment with no quick rollback | Sign-in failing for everyone after a rotation; readiness `503` | Business hours or the agreed window |
| SEV3 | Degraded behaviour with a workaround | One screen failing, slow responses, repeated retryable `409 CONFLICT` | Next business day |
| SEV4 | Cosmetic or question | Wording, layout | Backlog |

Response targets are blank by design: they are commitments the owner must choose.

## First 15 minutes (any SEV1/SEV2)

1. **Declare** the incident, name an incident lead and a scribe, open a private channel and an incident record. Write times in UTC.
2. **Stabilise without destroying evidence.** Prefer reversible containment: set the affected feature's flag to `false` on API and web
   ([deployment-and-rollback.md](deployment-and-rollback.md)), suspend the affected member (`organization.member.suspend` is reversible, see
   `docs/DATA_LIFECYCLE.md`), block at the proxy, or scale the API to zero. Do not drop tables, edit `_prisma_migrations`, disable RLS or grant `BYPASSRLS`.
3. **Preserve evidence** (next section) before restarting anything that holds in-memory state.
4. **Communicate** internally with facts only (what is known, what is not, next update time). Customer and regulator notification is a decision for the
   owner and legal/privacy contacts named in the ownership template; this runbook does not decide it.

## Suspected tenant-isolation breach (SEV1)

Tenant isolation is enforced by forced row-level security, transaction-local context, `SECURITY DEFINER` executors and service checks. A breach means one of
those failed or was bypassed. Steps:

1. **Contain**: disable business APIs (`NAVYIX_API_ENABLED=false` on the API) or the affected feature flag; keep the database up and read-only for investigators.
2. **Scope with the database**, as an administrator (the administrative login is not subject to RLS), on a **copy** where possible:
   - `AuditEvent` rows for the period (`actorId`, `action`, `orgId`, `projectId`, `requestId`, `at`); cross-check the actor's organization membership at that time.
   - Request IDs: every API response carries `X-Request-Id`, and `INTERNAL_ERROR`-class events carry the same ID; use them to link a customer report to log lines.
   - `WorkflowCommand` receipts show who changed what (writes), and `organization.export` audit rows show organization-wide extractions. Ordinary reads are **not** audited by the application, so request logs at the proxy are the only record of reads.
3. **Verify the controls on the live system** (read-only checks, run against a **non-production copy** if the live database cannot be touched):
   - `navyix_app` is not superuser/`BYPASSRLS`, is a member of `navyix_runtime` and owns no table; every table still has `relrowsecurity` and `relforcerowsecurity` (the same checks `assertRuntime()` makes and the restore drill repeats).
   - As `navyix_app` with no tenant context, `SELECT count(*) FROM "Project"` returns 0 and `SET row_security = off` is refused.
   - The executor functions are not executable by `PUBLIC`.
4. **Reproduce** with the real services against a disposable database (`node scripts/integration-lab.mjs --run` runs the two-organization isolation suite; add a failing test first).
5. **Fix forward** with a regression test; never ship the fix as a configuration relaxation. Re-run the gates and the labs on the fixed commit.
6. **Close** with a written post-incident review: timeline, root cause, affected organizations and records (counts, not data), what detected it, what would have detected it sooner.

## Secret exposure

Rotate immediately ([secrets-and-key-rotation.md](secrets-and-key-rotation.md)): session key (signs everyone out), invitation key (invalidates pending invitations), database passwords, OIDC client secret,
provider keys. Then review `AuditEvent` and provider logs for use of the exposed secret. A leaked **access token** expires with the provider's token lifetime; revoke at the provider.

## Evidence preservation

- Snapshot before changing anything: a `pg_dump --format=custom` of the affected database taken with the administrative login ([backup-restore.md](backup-restore.md)), stored encrypted with restricted access, with its SHA-256 recorded.
- Export the relevant `AuditEvent` rows and the application log lines (JSON events carry only codes and request IDs, by design) with their original timestamps; record the clock source.
- Keep the running image digest, configuration (without secrets) and the deployed commit SHA.
- Record every action taken, by whom and when, in the incident record; keep commands, not secret values.
- Do not run `apps/api/scripts/process-deletion-request.mjs` or any purge for an organization involved in an incident without a written decision from the owner; deleted rows persist only in backups until they expire.
- Chain of custody and legal hold are organizational processes that this repository does not provide.

## Exercise before the pilot

Hold at least one tabletop for each of: tenant-isolation breach, secret exposure and failed migration. Record the date, participants (names belong in your records, not here), gaps found and fixes.
Until an exercise is held and recorded, treat the exit item "incident/runbook exercise" as **not done**.

## Not verified here

Paging, on-call rota, log retention and centralisation, customer communication templates, legal/regulatory notification duties, forensic tooling.
