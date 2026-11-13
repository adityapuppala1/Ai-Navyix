# Data retention and deletion runbook

This page points to the authoritative description in [`docs/DATA_LIFECYCLE.md`](../DATA_LIFECYCLE.md) and adds the operational checklist. Nothing here is legal advice, and the retention
values are **pilot defaults that an owner and a qualified reviewer must confirm per customer agreement and applicable law**.

## Summary of what exists

| Capability | Status | Where |
| --- | --- | --- |
| Member suspend / reactivate / remove | Implemented, tested in the labs | `docs/DATA_LIFECYCLE.md` |
| Usage visibility (counts, not a bill) | Implemented | same |
| Organization export (owner only, bounded, audited) | Implemented; larger organizations need an operator export (not automated) | same |
| Deletion **request** (owner, slug-confirmed, deletes nothing) | Implemented | same |
| Deletion **processing** | Manual operator script, never run automatically | `apps/api/scripts/process-deletion-request.mjs` |
| Erasure of one member's personal data while the organization continues | **Not implemented** (needs a policy decision on audit integrity) | `docs/DATA_LIFECYCLE.md` |
| Backups, retention of backups, PITR | **Not configured in this repository** | [backup-restore.md](backup-restore.md) |
| Identity provider accounts and sessions | Provider-side, outside Navyix | `docs/DATA_LIFECYCLE.md` |

## Retention defaults (to be confirmed)

Taken from `docs/DATA_LIFECYCLE.md`: organization records are kept until the owner requests deletion; removed memberships and audit events stay with the organization; invitation codes are never stored (only hashes);
a deletion request is processed no earlier than 72 hours after it is made. Browser sessions expire within one hour (15 minutes idle). **Backup retention is whatever your deployment configures**: state it to
the customer, and remember that deleted organizations remain in backups until those expire.

The owner must decide and record: the retention period per data class, the backup retention window, how long audit data is kept after deletion, and who may approve an early deletion.

## Deletion checklist (operator)

Follow the procedure in `docs/DATA_LIFECYCLE.md` ("Operator procedure"); the order and the flags below were checked against the script:

1. Verify the requester out of band and that the 72-hour cooling-off period has passed (`--allow-early` only for a documented, owner-confirmed exception).
2. Confirm no legal hold, open incident ([incident-response.md](incident-response.md)) or open export obligation applies.
3. Dry run (read-only):
   `cd apps/api && MIGRATION_DATABASE_URL=<RLS-exempt admin login> node scripts/process-deletion-request.mjs --request <deletion-request-uuid>`
4. Execute: set `CONFIRM_ORG_DELETION=<organization-uuid>` and run the same command with `--execute --confirm-slug <org-slug>`. It runs one serializable transaction and aborts without changes on any error.
5. Store the printed JSON receipt (IDs and counts only) in the change record.
6. Record the date from which the organization's data is also out of backups (the backup retention window).
7. Tell the identity-provider owner to remove or disable the accounts if the agreement requires it.

The script refuses to run as a login subject to RLS (the application role) and is never started by the application, startup, CI or any schedule.

## Not verified here

The deletion script was exercised by the strict integration lab in earlier increments; this G6 work did not re-run it against a real environment. Backup expiry, provider-side deletion, legal retention requirements and
customer-specific deletion timelines are undefined and need owner decisions.
