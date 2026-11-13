# Pilot support ownership (template)

**Every field below is intentionally blank.** No name, address, rota or commitment has been invented. G6 requires a **named pilot support owner**; until a person with
authority fills this in and signs it off, that exit item is not met. Copy this file into your own records, fill it in there, and keep personal contact details out of the public repository.

| Field | Value |
| --- | --- |
| Pilot support owner (named person accountable for the pilot) | |
| Deputy / backup for the owner | |
| Release approver (explicit approval to deploy) | |
| Incident lead on call (SEV1/SEV2) | |
| Security / privacy contact | |
| Database administrator (migrations, backups, restores) | |
| Identity-provider administrator | |
| Customer-facing contact(s) | |
| Escalation path above the owner | |

## Support model (decisions for the owner)

| Item | Decision |
| --- | --- |
| Support hours (days, time zone) | |
| Pilot start and end dates | |
| First-response targets per severity ([incident-response.md](incident-response.md)) | SEV1: / SEV2: / SEV3: / SEV4: |
| How customers report issues (channel) and how requests are logged | |
| How an incident is declared and who is paged | |
| Customer notification rules for incidents and for data requests | |
| Maximum number of pilot organizations / users | |
| Operating budget for the pilot (hosting, identity provider, monitoring, AI provider if enabled) | |
| Backup retention window stated to customers | |
| Data deletion and export turnaround stated to customers | |
| Who may approve an early deletion or a restore over production | |
| Date of the last restore drill in the real environment | |
| Date of the last incident exercise | |

## Operational ownership matrix (fill in)

| Area | Owner | Runbook |
| --- | --- | --- |
| Deployments and rollbacks | | [deployment-and-rollback.md](deployment-and-rollback.md) |
| Backups and restore drills | | [backup-restore.md](backup-restore.md) |
| Secret and key rotation | | [secrets-and-key-rotation.md](secrets-and-key-rotation.md) |
| Monitoring and alert response | | [monitoring-and-alerts.md](monitoring-and-alerts.md) |
| Incidents | | [incident-response.md](incident-response.md) |
| Data export, retention and deletion | | [data-retention-and-deletion.md](data-retention-and-deletion.md) |
| Accessibility and browser regressions | | `docs/G6_LOCAL_EVIDENCE_2026-11-14.md` |

## Sign-off

| Role | Name | Date | Signature / reference |
| --- | --- | --- | --- |
| Pilot support owner | | | |
| Release approver | | | |
