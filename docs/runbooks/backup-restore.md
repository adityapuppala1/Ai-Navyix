# Backup and restore runbook

Status: the **procedure was drilled locally** with `node scripts/restore-drill.mjs --run` against two disposable PostgreSQL 17 containers
(source, then a second fresh target). Results are in `docs/G6_LOCAL_EVIDENCE_2026-11-14.md`. The drill proves the procedure and the integrity
checks on a small synthetic dataset. It does **not** prove recovery time or recovery point objectives, backups of a managed service,
encryption or retention of backup storage, or a restore of production-sized data.

## What must be backed up

| Item | Why | How |
| --- | --- | --- |
| The application database (all schemas: `public`, `browser_auth`, `navyix_ai`, `navyix_invitations`, `navyix_lifecycle`, `navyix_team`) | Every tenant record, audit event, receipt and `_prisma_migrations` | `pg_dump --format=custom` |
| **Cluster roles** (`navyix_runtime`, `navyix_app`, `navyix_browser` and the four executor roles) | A per-database dump does **not** contain roles. The drill's first restore attempt failed on `role "navyix_ai_executor" does not exist` because the executor roles are created by migrations at the cluster level. | `pg_dumpall --roles-only --no-role-passwords`, then keep only the `navyix_*` statements |
| Configuration and secrets (session key, invitation key, OIDC client secret, provider key, role passwords) | Needed to run the restored service, never to be stored with the data backup | Your secret manager (see [secrets-and-key-rotation.md](secrets-and-key-rotation.md)) |
| Image digests and the commit SHA of the running release | Restore the code that matches the schema | Release record |

Role **passwords** are deliberately excluded (`--no-role-passwords`); set fresh passwords on the target. Do not store the administrative
connection string in the backup job's logs.

## Backup (logical, per database)

Run with an identity that can read every table (the administrative login is exempt from RLS; the runtime login is not and would
silently dump nothing).

```sh
pg_dump -U <admin> -d <database> --format=custom --compress=6 --file navyix-<utc-timestamp>.dump
pg_dumpall -U <admin> --roles-only --no-role-passwords > navyix-roles-<utc-timestamp>.sql   # keep only the navyix_* statements
sha256sum navyix-*.dump navyix-roles-*.sql                                                  # store the digests apart from the files
```

The drill ran exactly the equivalent commands inside the container (`pg_dump --format=custom --compress=6`, `pg_dumpall --roles-only --no-role-passwords`).
Backups hold customer data: encrypt them at rest, restrict access, and apply the retention window you state to customers
(`docs/DATA_LIFECYCLE.md`: deleted organizations persist in backups until those expire).

## Restore (always into a new, empty database first)

1. Provision a fresh PostgreSQL 17 database (never restore over a live one as the first step).
2. Recreate roles **before** `pg_restore`, from the filtered role statements; then set fresh passwords:
   ```sql
   -- statements from the roles file, then:
   ALTER ROLE navyix_app PASSWORD '<new>';
   ALTER ROLE navyix_browser PASSWORD '<new>';
   ```
3. Restore with `--exit-on-error` so a partial restore cannot be mistaken for a good one:
   ```sh
   pg_restore -U <admin> -d <database> --exit-on-error navyix-<utc-timestamp>.dump
   ```
4. **Verify before any traffic** (the drill automates all of these):
   - Same tables, same `_prisma_migrations` rows (names, checksums, applied state).
   - Row count per table equal, and a content checksum per table equal (`md5` of the ordered row text).
   - Forced RLS (`relrowsecurity` and `relforcerowsecurity`) still on every table that had it.
   - `navyix_app` is not superuser/`BYPASSRLS`, is a member of `navyix_runtime`; the `navyix_ai`, `navyix_invitations`, `navyix_lifecycle` executor functions exist and are not executable by `PUBLIC`.
   - The application's own `assertRuntime()` checks pass for every repository when connecting as `navyix_app`.
   - Without a tenant context the runtime role sees zero rows; `SET row_security = off` is refused; organization A cannot read organization B.
5. Point a **non-production** API at the restored database and sign in with a real identity before cut-over.
6. Record: backup identifier, restore start/end, who verified, and the verification output.

### Things the drill taught (keep these)

- **Executor roles are not in `roles.sql`.** Restoring a dump into a cluster that only ran `roles.sql` and `browser-roles.sql` fails. Use the role dump above.
- **Owner-only ACLs and CHECK text are re-rendered.** After restore a table that had an explicit owner-only ACL shows `NULL` (default), and nested `AND` chains in `CHECK` constraints are re-parenthesised. Both are equivalent, and the drill's comparison normalises exactly those two cases and nothing else; a plain `pg_dump --schema-only` diff will show them.
- The restored database accepts ordinary writes through the service layer (the drill performs one).
- A negative control (one row changed on the target) must be detected by the content checksum; the drill asserts this each run.

## Running the drill

```sh
node scripts/restore-drill.mjs                          # preflight only; creates nothing
node scripts/restore-drill.mjs --run --report <new path> # both containers, then removes them; existing report paths are refused
```

Requirements: Docker Engine 28+ on a local context, the `postgres:17-alpine` image already present (never pulled by the script) and installed dependencies.
Containers are published on `127.0.0.1` only, use per-run random credentials, and are labelled `io.navyix.restore-drill.run`; the script removes only
containers carrying its own run label. Exit code 0 means every check passed and cleanup succeeded.

## Not verified here

RTO/RPO, restore of production-sized data, WAL archiving or point-in-time recovery, managed-database snapshots, cross-region copies, backup
encryption, access control and retention of backup storage, extensions or other databases in the cluster, `postgresql.conf` / `pg_hba.conf`, and
application behaviour after restore in a deployed environment.
