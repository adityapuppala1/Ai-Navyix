# Organization data lifecycle (G4) — members, ownership, usage, export, erasure, deletion and retention

Opt-in increment. Disabled unless `NAVYIX_API_ENABLED=true` **and** `NAVYIX_LIFECYCLE_ENABLED=true` on the API
(and `NAVYIX_BROWSER_ENABLED=true` + `NAVYIX_LIFECYCLE_ENABLED=true` on the web for the screen). Migrations
`202611130008_customer_lifecycle` and `202611140010_lifecycle_remainders` must be applied by the migration
administrator first; the API refuses to start the feature (`assertRuntime`) if a migration, forced RLS on all four
lifecycle tables or the restricted function owner is missing.

Nothing here is legal advice. The retention periods below are **operational defaults for the pilot**, not
statements about any law or contract. Each customer agreement and the applicable law decide the real
obligations; a qualified reviewer must confirm them before production use.

## What owners and administrators can do

| Operation | Who | Route (API `/v1`, browser `/api/browser/api`) | Effect |
| --- | --- | --- | --- |
| List members | OWNER, ADMIN | `GET orgs/:org/lifecycle/members?after&limit` | Email, role, status (`active`/`suspended`/`removed`), member revision, `changeable` |
| Suspend | OWNER (anyone except self); ADMIN (contributor/reviewer/viewer only) | `POST orgs/:org/lifecycle/members/:user/suspend` `{expectedRevision}` | `Membership.active=false`. Reversible. |
| Reactivate | same | `.../reactivate` | Only from `suspended`. Restores organization membership; existing project grants apply again. |
| Remove | same | `.../remove` | `Membership.active=false` **and** every project grant in the organization switched off. Reversible only by an owner restore (below). |
| Restore a removed member | OWNER | `.../restore` `{expectedRevision}` | Only from `removed`, account active, no erasure request. Membership active again **as VIEWER**; project grants stay off. |
| Transfer ownership | OWNER | `.../transfer-ownership` `{expectedRevision}` | Target (active, not already owner, not self) becomes OWNER; the acting owner becomes ADMIN, atomically. |
| Request member erasure | OWNER | `POST orgs/:org/lifecycle/members/:user/erasure-requests` `{expectedRevision, reason}` | Records a request for a **removed** member. **Erases nothing**; an operator processes it. |
| Cancel erasure request | OWNER | `POST orgs/:org/lifecycle/erasure-requests/:id/cancel` `{}` | Closes an open erasure request. |
| Usage | OWNER, ADMIN | `GET orgs/:org/lifecycle/usage` | Counts from stored rows; see below. |
| Export | OWNER | `POST orgs/:org/lifecycle/export` `{}` | Paged JSON of the organization's records (up to 15 MB); audited. |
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
- Administrators cannot change owners or other administrators (`403 ROLE_FORBIDDEN`). Restore, ownership
  transfer and erasure requests are owner-only; for administrators they are `404` like export and deletion.
- **Ownership transfer** never leaves zero owners: under the organization row lock the target becomes OWNER first
  and the acting owner becomes ADMIN in the same transaction. Self-transfer is `409 SELF_CHANGE`; a target that is
  already an owner, suspended, removed or account-disabled is `409 INVALID_TRANSITION`. Both members' revisions
  increase. Authority is rechecked before replay, so the former owner cannot replay the transfer. Two concurrent
  transfers by one owner: one wins, the other is refused (`404` or `409 CONFLICT`) — executed in the live suite.
  Decision to confirm: the former owner becomes **ADMIN** (not VIEWER, and not a second owner).
- **Restore** brings a removed member back as **VIEWER** (least privilege); their former role and project grants
  are not restored (grant again on Team access). Refused with `409 ERASURE_RECORDED` while an erasure is
  requested or after it completed, and `409 INVALID_TRANSITION` if the member is not removed or the account is
  disabled.
- Removal refuses to leave a project without an active project owner/administrator (`409 SOLE_PROJECT_ADMIN`);
  grant another project administrator on Team access first. Suspension is not blocked by this rule (it is the
  emergency action) and is reversible.
- Expected revision: every change must carry the member revision shown in the list (`409 CONFLICT` if stale).
- Authorization is rechecked **before** an idempotent replay: a suspended administrator cannot recover an
  earlier result.
- Every change writes an `AuditEvent` (`organization.member.suspend|reactivate|remove|restore`,
  `organization.ownership.transfer`, `organization.member.erasure.request|cancel`; actor, before/after, roles,
  revision, request ID/hash) in the same transaction as the change and its receipt.
- Cross-organization requests return `404` without revealing whether the organization exists.

### When a change takes effect

Every API request loads the caller's `User`/`Membership`/`Organization` rows inside its own transaction
(`PrismaWorkflowRepository.actor`, the team, directory, invitation and lifecycle functions). There is no
membership cache, so a suspension or removal takes effect on the member's **next request**. An existing
browser session cookie stays valid as a session, but every organization-scoped request it makes is denied.
Removing someone from the identity provider is a separate, provider-side step.

A removed member cannot rejoin through a new invitation (the invitation function refuses an existing inactive
membership). An owner restores them instead (as VIEWER).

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

`navyix-organization-export/2` JSON: organization (id, name, slug, createdAt), members (id, email, role,
status), projects with their workflow state and project-access rows, saved assessments, saved GitHub
observations, invitations (**without token hashes**), deletion requests, member erasure requests (IDs and states,
no reason text) and the latest 2000 audit events (metadata not included). `/2` has the same sections as `/1`
plus `erasureRequests`; `limits` now states `storedBytes` and `documentBytes`.

**Large-export design (paged, one transaction).** The former single `jsonb` document was capped at 3.5 MB because
the browser boundary read at most 4 MB. Now the API (`PrismaLifecycleRepository.exportDocument`) opens **one**
serializable transaction (50 s), calls the guarded function once for the audited header (`export`: owner check,
stored-size check, `organization.export` audit row, small sections) and then reads the large sections page by
page (`export.page`: members 500, projects 4, saved assessments 20, GitHub observations 100 per page, keyset
cursors). It assembles the document in memory and returns it as one JSON response. Consequences:

- One consistent snapshot; the audit row commits only together with a complete read. A refused or failed export
  rolls back and is not audited.
- `export.page` is refused unless **this transaction** already wrote the caller's export audit row with the same
  request ID (checked with the row's `xmin` against `pg_current_xact_id()`), so pages cannot be read unaudited.
- Limits: refused with `413 EXPORT_TOO_LARGE` before anything is read when stored workflow/snapshot/observation
  JSON exceeds **12 MB**, or while assembling when the document would exceed **15 MB**. The browser boundary
  reads at most **16 MB** for this one route (60 s), every other route keeps its 4 MB/15 s bound; the browser
  client allows 90 s. Larger organizations still need the operator's administrative export (not automated).
- The export takes **no** organization row lock (members/usage never did): one serializable transaction gives a
  consistent snapshot, so a long export does not block member changes or invitation acceptance. Mutations keep
  `FOR UPDATE`.
- Timeouts: API export transaction **50 s** < browser boundary 60 s < browser client 90 s, so an export that is
  too slow fails as a whole, rolls back, and is not audited.
- Not streamed: the API and the browser boundary each hold the document in memory once (≤ 16 MB). Streaming was
  not needed for these bounds and would have added partial-response failure modes.
- The browser saves the file locally (`navyix-export-<slug>-<date>.json`, compact JSON); nothing is stored
  server-side. Export is a POST (CSRF-protected) because it writes an audit record.

## Member personal-data erasure: request, then operator procedure

For a person who has left while the organization continues. Self-service never erases anything: an owner first
**removes** the member, then records an erasure request with a reason (Members screen, confirmation dialog). The
request blocks restore and can be cancelled while open. One open-or-completed request per member.

### What is erased, pseudonymised and kept

| Data | Treatment | Why |
| --- | --- | --- |
| Member email on this organization's invitation rows (addressed to them or accepted by them) | **Pseudonymised** to `erased-<invitation id>@erased.invalid` | Invitation rows are referenced by receipts; deleting them would break history |
| `User` email, OIDC issuer and subject — **only if** the person has no membership in any other organization | **Pseudonymised** (`erased-<user id>@erased.invalid`, issuer `urn:navyix:erased`, subject = user ID) and `active=false` | The identity-provider account no longer maps to Navyix; a later sign-in is a stranger with no access |
| `User` row when the person is still a member elsewhere | **Kept unchanged** in the database (receipt says `retain-shared`) | It is another organization's data too; erase there separately |
| Email shown to **this** organization (member list, export `members`, project Team access list, AI approval/run/decision `createdBy`/`decidedBy`) | **Always the pseudonym** `erased-<user id>@erased.invalid` once the request is completed, shared identity or not | Computed at read time from the completed request by one shared SQL helper (see "Erasure display"); other organizations the person belongs to keep seeing their real email |
| `Membership` row (role, inactive), member status, project-access rows | Kept | They hold only internal UUIDs; constraints and audit refer to them |
| Audit events | **Kept, never edited**; one new `organization.member.erasure.complete` row (actor NULL = operator) | Audit integrity: history stays complete and append-only; it refers to the internal UUID, which becomes a pseudonym once the email/subject are gone. Audit metadata contains no emails by design |
| Workflow records, saved assessments, AI runs, receipts | Kept | They reference the UUID only. **Free text people typed into records (e.g. a name in a requirement) is not scanned or changed** |
| Backups, identity provider account, browser sessions, external logs | Not touched | Same limits as organization deletion (below) |

### Operator procedure (manual, explicit)

1. Verify the request out of band (the owner on the request, the person's identity).
2. Dry run (read-only; prints IDs, the plan and counts, never emails):

   ```sh
   cd apps/api
   MIGRATION_DATABASE_URL=<RLS-exempt admin login> node scripts/process-member-erasure.mjs --request <erasure-request-id>
   ```

3. Execute (all required; anything missing or mismatched aborts before any change; 72-hour cooling-off after the
   request unless `--allow-early` with a documented owner confirmation):

   ```sh
   MIGRATION_DATABASE_URL=<admin> CONFIRM_MEMBER_ERASURE=<organization-id> \
     node scripts/process-member-erasure.mjs --request <id> --execute --confirm-user <member-user-id>
   ```

   One serializable transaction re-checks that the request is open and the member is still removed, then
   pseudonymises as above, marks the request `completed` and appends the completion audit row. The executor role
   can create and cancel requests but can never complete them (row policy + column grants).
4. Store the printed JSON receipt (IDs and counts only) in the change record.

### Erasure display (migration `202611140011_erasure_display`)

The former gap (Team access list and AI `createdBy`/`decidedBy` still showing a *shared* identity's real email in
the erasing organization) is closed. Every read path that shows a member's email now goes through one helper,
`navyix_lifecycle.member_email(org, user, email)`, which returns `erased-<user id hex>@erased.invalid` when this
organization has a `completed` erasure request for that user, otherwise the email unchanged.

Why this shape: `erasure_request` has forced RLS and only `navyix_lifecycle_executor` may read it. Instead of
granting the team or AI executors SELECT on the table (or a policy on it), the helper is `SECURITY DEFINER`, owned by
`navyix_lifecycle_executor`, runs with `row_security=on`, and **refuses any organization other than the one bound
in the transaction** (`navyix.org_id`), so it can answer only "is this user erased in *my* organization", only as
the substituted value. EXECUTE is granted to `navyix_team_executor` and `navyix_ai_executor` (NOLOGIN roles that
own the calling definer functions), never to `navyix_runtime` or PUBLIC; those two roles get schema USAGE only, no
table privilege. `navyix_team.directory`, `navyix_ai.execute` and `navyix_lifecycle.execute` were replaced in place
with the same owner, signature, `SECURITY DEFINER`, `search_path`, `row_security` and single runtime EXECUTE grant;
a unit test checks the bodies differ from the previous definitions only in the email expressions.

Read paths checked (result):

| Path | Shows email? | Result |
|---|---|---|
| `navyix_lifecycle.execute` `members`, export `members` page | yes | via helper (behaviour as in 202611140010) |
| `navyix_team.directory` (Team access list, incl. inactive grants) | yes | **fixed**, via helper |
| `navyix_team.change_member` result/receipt | no | no change |
| `navyix_ai.execute` `approvals` `createdBy`, `runs` `createdBy`, `run.get`/`run.complete` `createdBy` and decisions `decidedBy` | yes | **fixed**, via helper |
| `navyix_ai` stored receipts (`approval.create/revoke`, `decision.record`) | no (IDs only) | no change |
| `navyix_invitations.execute` `list`; lifecycle export `invitations` | invitation address | rows are pseudonymised in place by the operator script (addressed to or accepted by the member in this organization) |
| `navyix_lifecycle.execute` export `auditEvents`, `erasureRequests`, `projects.access` | no (UUIDs only) | no change |
| Organization directory (`organization-directory.mjs`) | no (own memberships only) | no change |
| Workflow/evidence-journal repositories (`repository.mjs`, `evidence-journal-repository.mjs`) | no (actor UUID; caller's own row only) | no change |
| Workflow state, snapshots, journal records | no (actor UUIDs) | no change; free text typed by people is not scanned |

Not covered: emails inside free text, backups, external logs and browser sessions (as above).

Executed 2026-11-14 (local): `packages/server/test/erasure-display.test.mjs` (4 static checks) passed.
`packages/server/test/erasure-display-live.test.mjs` passed in `node scripts/integration-lab.mjs --run --full`
(122/122 live tests, full build passed). It covers a person in orgs A and B, removed and erased in A with the
identity retained. In A, the Team list (inactive grant), AI approvals, runs, run `createdBy` and decision
`decidedBy` all show the pseudonym. B shows the real email everywhere. It also checks that the runtime role cannot
call the helper or read erasure rows, and that the replaced functions keep their owners, `SECURITY DEFINER`,
`search_path` and single runtime grant. Not proven: behaviour on a production database or with real customer data.

An erased member cannot be restored; re-adding the person later means a new invitation and a new identity.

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

   One serializable transaction deletes the organization's rows child-first (lifecycle/erasure/invitation records,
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
| Open member erasure request | Processed no earlier than 72 hours after the request | Cooling-off; restore is blocked meanwhile |
| Invitation records | Kept (bounded to 200/org) | Codes are never stored; only hashes |
| Audit events | Kept with the organization | Deleted by the operator procedure |
| Open deletion request | Processed no earlier than 72 hours after the request | Cooling-off for mistaken requests |
| Backups | Per the deployment's backup policy | Not configured here |

Erasure of an individual member's personal data while the organization continues is described above; the
choice to pseudonymise (not delete) and to keep audit rows unchanged is a policy decision for the owner and a
qualified reviewer to confirm.

## Verification

```sh
node --test packages/server/test/lifecycle*.test.mjs packages/server/test/erasure-display*.test.mjs packages/browser-session/test/lifecycle.test.mjs scripts/test/data-lifecycle.test.mjs
python tests/members_browser.py
node scripts/integration-lab.mjs --run --full --report .navyix/<new-report>.json   # lifecycle-live + lifecycle-remainders-live + erasure-display-live
node scripts/connected-lab.mjs --run --report .navyix/<new-report>.json             # real Keycloak + browser
```

## Rollback

Set `NAVYIX_LIFECYCLE_ENABLED=false` on API and web. Keep the migrations and their records; do not drop
lifecycle tables or weaken policies to roll back the interface. Migration `202611140010` replaces the guarded
function in place; an API build older than it expects export format `/1` and must not run against it with the
feature enabled (its export would fail closed). Suspensions already applied remain in effect
(they are ordinary `Membership.active=false` rows) until an owner reactivates them with the feature enabled or
an operator changes them administratively.
