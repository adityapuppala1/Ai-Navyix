# Organization data lifecycle (G4) — members, usage, export, deletion and retention

Opt-in increment. Disabled unless `NAVYIX_API_ENABLED=true` **and** `NAVYIX_LIFECYCLE_ENABLED=true` on the API
(and `NAVYIX_BROWSER_ENABLED=true` + `NAVYIX_LIFECYCLE_ENABLED=true` on the web for the screen). Migration
`202611130008_customer_lifecycle` must be applied by the migration administrator first; the API refuses to
start the feature (`assertRuntime`) if the migration, forced RLS or the restricted function owner is missing.

Nothing here is legal advice. The retention periods below are **operational defaults for the pilot**, not
statements about any law or contract. Each customer agreement and the applicable law decide the real
obligations; a qualified reviewer must confirm them before production use.

## What owners and administrators can do

| Operation | Who | Route (API `/v1`, browser `/api/browser/api`) | Effect |
| --- | --- | --- | --- |
| List members | OWNER, ADMIN | `GET orgs/:org/lifecycle/members?after&limit` | Email, role, status (`active`/`suspended`/`removed`), member revision, `changeable` |
| Suspend | OWNER (anyone except self); ADMIN (contributor/reviewer/viewer only) | `POST orgs/:org/lifecycle/members/:user/suspend` `{expectedRevision}` | `Membership.active=false`. Reversible. |
| Reactivate | same | `.../reactivate` | Only from `suspended`. Restores organization membership; existing project grants apply again. |
| Remove | same | `.../remove` | `Membership.active=false` **and** every project grant in the organization switched off. Not reversible in the product. |
| Usage | OWNER, ADMIN | `GET orgs/:org/lifecycle/usage` | Counts from stored rows; see below. |
| Export | OWNER | `POST orgs/:org/lifecycle/export` `{}` | Bounded JSON of the organization's records; audited. |
| Request deletion | OWNER | `POST orgs/:org/lifecycle/deletion-requests` `{reason, confirmSlug}` | Records a request. **Deletes nothing.** |
| Cancel deletion request | OWNER | `POST orgs/:org/lifecycle/deletion-requests/:id/cancel` `{}` | Closes the open request. |

All writes require the browser session, same-origin `Origin`, the CSRF header and an `Idempotency-Key` UUID.
Retrying with the same key returns the original result; reusing it for a different change is `409`.

### Protections (enforced inside one guarded database function, not by the browser)

- Identity is the verified token's issuer + subject only. Email, role or organization claims from the token or
  the browser are never used for authorization. The caller's role is read from `Membership` in the same
  transaction, with the organization row locked (`FOR UPDATE`) so concurrent changes serialize.
- **Last owner**: an organization always keeps one active owner (`409 LAST_OWNER`).
- **No self-lockout**: nobody suspends or removes their own membership (`409 SELF_CHANGE`; the sole owner
  gets `LAST_OWNER`).
- Administrators cannot change owners or other administrators (`403 ROLE_FORBIDDEN`).
- Removal refuses to leave a project without an active project owner/administrator (`409 SOLE_PROJECT_ADMIN`);
  grant another project administrator on Team access first. Suspension is not blocked by this rule (it is the
  emergency action) and is reversible.
- Expected revision: every change must carry the member revision shown in the list (`409 CONFLICT` if stale).
- Authorization is rechecked **before** an idempotent replay: a suspended administrator cannot recover an
  earlier result.
- Every change writes an `AuditEvent` (`organization.member.suspend|reactivate|remove`, actor, before/after,
  revision, request ID/hash) in the same transaction as the change and its receipt.
- Cross-organization requests return `404` without revealing whether the organization exists.

### When a change takes effect

Every API request loads the caller's `User`/`Membership`/`Organization` rows inside its own transaction
(`PrismaWorkflowRepository.actor`, the team, directory, invitation and lifecycle functions). There is no
membership cache, so a suspension or removal takes effect on the member's **next request**. An existing
browser session cookie stays valid as a session, but every organization-scoped request it makes is denied.
Removing someone from the identity provider is a separate, provider-side step.

A removed member cannot rejoin through a new invitation (the invitation function refuses an existing inactive
membership). Restoring a removed member is an administrative operation.

## Usage visibility

Read-only counts from real rows, never a bill. `limit` is the enforced pilot limit, or `null` where none is
enforced:

| Key | Source | Enforced limit |
| --- | --- | --- |
| `projects` | `Project` rows | 100 (project creation) |
| `activeMembers` / `inactiveMembers` | `Membership` × `User.active` | none |
| `pendingInvitations` | live pending invitations | 50 |
| `invitationRecords` | all invitation rows | 200 |
| `savedAssessments` | `WorkflowSnapshot` rows | none (each project ≤ 3 MB) |
| `githubObservations` | `GitHubObservation` rows | none |
| `auditEvents` | `AuditEvent` rows | none |

No billing, plan or payment logic exists. Commercial limits need separate confirmation (DELIVERY_PLAN G4).

## Export

`navyix-organization-export/1` JSON: organization (id, name, slug, createdAt), members (id, email, role,
status), projects with their workflow state and project-access rows, saved assessments, saved GitHub
observations, invitations (**without token hashes**), deletion requests and the latest 2000 audit events.

- Owner only; each export writes an `organization.export` audit event with the byte size.
- Bounded: refused with `413 EXPORT_TOO_LARGE` when stored workflow/snapshot/observation JSON exceeds 3 MB or
  the document exceeds 3.5 MB (the browser boundary accepts at most 4 MB). Larger organizations need the
  administrative export (a `pg_dump` filtered by organization performed by an operator) — not automated.
- The browser saves the file locally (`navyix-export-<slug>-<date>.json`); nothing is stored server-side.
- Export is a POST (CSRF-protected) because it writes an audit record.

## Deletion: request, then operator procedure

Self-service never deletes data. An owner records a request after typing the organization slug. The request
can be cancelled while open. One open request per organization.

### Operator procedure (manual, explicit)

1. Verify the requester out of band (the owner identity on the request, the organization's contract contact).
2. Confirm the retention hold has passed: the script enforces a **72-hour cooling-off period** after the
   request; `--allow-early` exists only for a documented, owner-confirmed exception.
3. Ensure an export was offered/delivered if the agreement requires it.
4. Dry run (read-only; prints IDs and per-table counts, no names or emails):

   ```sh
   cd apps/api
   MIGRATION_DATABASE_URL=<RLS-exempt admin login> node scripts/process-deletion-request.mjs --request <deletion-request-id>
   ```

5. Execute (all of these are required; anything missing or mismatched aborts before any change):

   ```sh
   MIGRATION_DATABASE_URL=<admin> CONFIRM_ORG_DELETION=<organization-id> \
     node scripts/process-deletion-request.mjs --request <id> --execute --confirm-slug <org-slug>
   ```

   One serializable transaction deletes the organization's rows child-first (lifecycle/invitation records,
   GitHub observations, snapshots, commands, workflow states, reserved normalized tables, project access,
   projects, AI-source grants, memberships, audit events, the deletion request, the organization). It then
   deletes `User` rows of former members **only** if nothing else (another organization's membership,
   invitation, lifecycle record) still refers to them. On any error nothing is deleted.
6. Store the printed JSON receipt (IDs and counts only) in the operator's change record. The receipt is the
   only remaining trace inside Navyix's control; the in-database audit trail is deleted with the organization.

The script refuses to run as a login that is subject to RLS (the application role); it is never started by the
application, startup, CI or any schedule.

### Not covered by the script (document per deployment)

- **Backups/PITR**: deleted rows persist in backups until those backups expire. Pilot default: state the backup
  retention window to the customer; do not restore a deleted organization from backup except on a documented
  request. No backup system is configured in this repository.
- **Identity provider accounts** and provider sessions (Keycloak/Cognito) are managed by the provider.
- **Browser sessions** (`browser_auth.sessions`) are not linked to organizations; they expire within one hour
  (15 minutes idle) and grant nothing once memberships are gone.
- **Logs** outside PostgreSQL contain only fixed event codes and request IDs by design.
- **Removed users without other memberships but still referenced** (e.g. an invitation they created in another
  organization) are kept; review them manually.

## Retention defaults (pilot, to be confirmed per agreement)

| Data | Default | Notes |
| --- | --- | --- |
| Organization records while active | Kept until the owner requests deletion | No automatic expiry |
| Suspended/removed memberships | Kept with the organization (audit/traceability) | Removal is not erasure |
| Invitation records | Kept (bounded to 200/org) | Codes are never stored; only hashes |
| Audit events | Kept with the organization | Deleted by the operator procedure |
| Open deletion request | Processed no earlier than 72 hours after the request | Cooling-off for mistaken requests |
| Backups | Per the deployment's backup policy | Not configured here |

Erasure of an individual member's personal data **while the organization continues** (email on `User`, audit
actor IDs) is not implemented; it needs a policy decision about audit integrity and is listed as remaining work.

## Verification

```sh
node --test packages/server/test/lifecycle*.test.mjs packages/browser-session/test/lifecycle.test.mjs
python tests/members_browser.py
node scripts/integration-lab.mjs --run --full --report .navyix/<new-report>.json   # includes lifecycle-live.test.mjs
node scripts/connected-lab.mjs --run --report .navyix/<new-report>.json             # real Keycloak + browser
```

## Rollback

Set `NAVYIX_LIFECYCLE_ENABLED=false` on API and web. Keep the migration and its records; do not drop
lifecycle tables or weaken policies to roll back the interface. Suspensions already applied remain in effect
(they are ordinary `Membership.active=false` rows) until an owner reactivates them with the feature enabled or
an operator changes them administratively.
