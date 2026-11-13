# Navyix operating runbooks (G6 draft)

These documents exist so a pilot team has something concrete to review, rehearse and correct. They were written
against the repository as of 2026-11-14 and every command, flag, environment variable, endpoint and event name in
them was checked against the code. **None of them has been executed in a real environment.** Parts that were
executed locally (the restore drill, the load baseline, the browser/accessibility audits) are linked to their
evidence; everything else is a procedure that still needs a rehearsal by a named owner.

Nothing here authorises a deployment, a customer migration or production flags. Those are separate approvals
(`docs/DELIVERY_PLAN.md`, G6). Feature flags stay off until the gate is accepted.

| Runbook | Covers | Local evidence |
| --- | --- | --- |
| [deployment-and-rollback.md](deployment-and-rollback.md) | Release order, migration ordering, flags default-off, rollback without data reversal | Builds and labs only; no deployment performed |
| [backup-restore.md](backup-restore.md) | Logical backup, restore, verification, what a backup does not contain | `node scripts/restore-drill.mjs --run` (see `docs/G6_LOCAL_EVIDENCE_2026-11-14.md`) |
| [secrets-and-key-rotation.md](secrets-and-key-rotation.md) | Session key, OIDC client secret, invitation key, database role passwords, AI provider key | None (procedures derived from code behaviour) |
| [incident-response.md](incident-response.md) | Severity, tenant-isolation breach, evidence preservation, communication | None |
| [monitoring-and-alerts.md](monitoring-and-alerts.md) | Health and readiness endpoints, the error events the code emits, alerts to configure | None (no monitoring system exists in this repository) |
| [data-retention-and-deletion.md](data-retention-and-deletion.md) | Retention defaults and the operator deletion procedure | Covered by existing lab tests; see `docs/DATA_LIFECYCLE.md` |
| [support-ownership.md](support-ownership.md) | Template with deliberately blank owner fields | n/a |
| [../PILOT_ACCEPTANCE_CHECKLIST.md](../PILOT_ACCEPTANCE_CHECKLIST.md) | Every G6 exit-evidence item mapped to executed locally / needs real environment / needs owner decision | n/a |

Conventions: `<angle brackets>` are values you supply. Never paste secrets, connection strings with passwords, access
tokens or session cookies into tickets, chat or these files.
