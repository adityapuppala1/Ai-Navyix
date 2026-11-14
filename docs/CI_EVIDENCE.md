# Signed CI evidence (G5 part 2)

Status: implemented behind an opt-in flag, default off. It was validated only with a clearly labelled
**local fake source**. No real CI provider, GitHub webhook or internet delivery is implemented or proven.
What was executed is in `docs/G5_PART2_VALIDATION_2026-11-14.md`.

## What it does

The delivery plan (G5) asks to "associate collected build/test results with exact artifacts, environments and
versioned requirements", to "add durable ingestion/reconciliation", and to "preserve the distinction between
manually supplied evidence, observed provider metadata and verified report/artifact relationships".

1. An organization **owner or admin** who is also an owner or admin of the project registers a CI source on the
   evidence screen. The signing key is shown in the creation response. An exact replay of the same request
   (same Idempotency-Key) shows it again only within 15 minutes and only while the source is active; after that,
   or after revocation, the replay returns no key material. Navyix stores only the key's SHA-256 fingerprint.
2. The CI system signs each result payload and posts it to
   `POST /v1/ci/orgs/{orgId}/registrations/{registrationId}/deliveries` on the API. The request carries no user
   token or cookie.
3. Navyix checks the signature and the timestamp. It validates the payload and associates it with an exact
   recorded build, artifact digest, environment, commit (optional) and test-case revision. It then stores one
   immutable `navyix_ci.delivery` row with its provenance.
4. Readiness (`GET .../readiness`) loads the project's stored deliveries. It re-associates them against the
   **current** project state in `packages/workflow/src/workflow.mjs` (`ciReports`). Deliveries from a revoked
   source no longer count (the UI still lists them as "Source revoked"). If the build has a recorded commit, a
   delivery must name that same commit. A matching delivery is then cited exactly like a user-imported test run:
   no more favourably. The criterion reason and `evidence[].provenanceDetail` name the source, delivery
   ID, payload digest, signing time and receive time, and say whether the evidence is independent.
5. The evidence screen lists deliveries (search, sort, pagination). A drawer shows each delivery's provenance,
   association and results. Owners and admins can register and revoke sources there.

### Evidence classes

| Class | Where it comes from | `independent` |
|---|---|---|
| Manually supplied | `build.add` / `results.import` (user-entered JSON) | never |
| Observed provider metadata | GitHub inspector and journal (`readinessEffect: 'none'`) | never; not used by readiness |
| Signed CI delivery | `navyix_ci.delivery` | `true` only if the source is marked independent **and** the signature was verified |
| Sample | the local sample project | never |

`CI_SOURCES` in `packages/workflow/src/workflow.mjs` lists exactly one source: `fake-lab`, labelled
`FAKE LAB SOURCE`, with `independent: false`. Today no delivery can therefore be independent evidence. A real
provider must be added there, and to the migration's `source` check, only after it is implemented and validated.

Saved assessments (`assessment.create`) are computed by the workflow command. They do not include CI
deliveries; only the live readiness view does. This is a pending decision (see `docs/DECISIONS.md`).

## Configuration

| Variable | Meaning |
|---|---|
| `NAVYIX_CI_EVIDENCE_ENABLED` | `true`/`false` (default off). Requires `NAVYIX_API_ENABLED=true`. API startup fails on any other value. |
| `NAVYIX_CI_SOURCE` | Must be `fake-lab`. Any other value fails startup. `fake-lab` is refused when `NODE_ENV=production`. |
| `NAVYIX_CI_SIGNING_KEY` | Master key: 43–128 base64url characters (at least 32 random bytes). Obviously weak keys (fewer than 20 distinct characters or bytes, e.g. one repeated character) fail startup. Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Never logged or stored in the database. |

The web page `/workspace/evidence` appears when `NAVYIX_BROWSER_ENABLED=true` and either
`NAVYIX_GITHUB_ENABLED` or `NAVYIX_CI_EVIDENCE_ENABLED` is `true`. Each part of the screen shows only when its
own flag is on.

## Signing

```
secret     = "nvci1_" + base64url(HMAC-SHA256(master key, "navyix-ci-v1:{org}:{registration}:{nonce}"))
signature  = "v1=" + hex(HMAC-SHA256(secret, "{timestamp}.{deliveryId}." + raw body bytes))
headers    = x-navyix-delivery: <UUID>, x-navyix-timestamp: <unix seconds>, x-navyix-signature: <signature>
```

The payload (at most 256 KiB, JSON) is
`{schemaVersion: 1, kind: 'navyix-ci-test-results', runId, buildId, artifactDigest, environment, commitSha?, executedAt, runUrl?, results: [{testCaseId, testCaseRevision, status}]}`.
Any `orgId`, `projectId` or other unknown field is rejected.

## Threat model for the ingestion endpoint

| Threat | Handling |
|---|---|
| Unauthenticated or forged delivery | HMAC-SHA256 over timestamp, delivery ID and the exact body bytes, with a per-registration key. Constant-time comparison (`timingSafeEqual` on equal-length buffers). Bad signatures, unknown registrations and wrong organizations all return the same `401 SIGNATURE_INVALID`. |
| Key theft from the database or logs | The key is derived on the API from the master key. The database stores a nonce and a fingerprint; neither signs anything without the master key. Keys never enter audit rows or logs. The lab redacts the master key and the shown key from every report. |
| Cross-tenant injection | The URL organization is bound to the transaction (`navyix.org_id`). The registration must belong to that organization (RLS plus a predicate). The project always comes from the registration. Payload organization or project identifiers are rejected. Another organization's key or registration fails with 401. |
| Replay | The timestamp must be within ±300 s. A delivery ID is unique per registration: the same ID with the same digest is an idempotent duplicate (200); with a different digest it is refused (`409 DELIVERY_REPLAY`). |
| Oversized payloads / slow bodies | An unverified-traffic slot is taken **before** the body is read (see below). `Content-Length` and the streamed size are capped at 256 KiB (413). The body has a 3 s timeout, and unverified traffic is limited to 4 concurrent requests per address and 64 overall, so a few slow senders cannot hold every slot. Only uncompressed JSON is accepted. Duplicate signature headers are refused. |
| Flooding / cross-tenant denial of service | Two separate in-memory budgets. **Unverified** traffic is keyed by the socket's client address (`req.socket.remoteAddress`; forwarded headers are never trusted): 120 per address per minute, 1200 per minute in total, 16 concurrent, 4 concurrent per address. The **verified** budget (60 per registration per minute, 600 per minute in total, 8 concurrent) is charged only after the signature verifies, so junk requests cannot consume another tenant's or the global verified budget or hold verified slots. All 429 responses carry `Retry-After`. Pilot cap of 1000 stored deliveries per project. **These limits are per API process, not shared** (NOT PROVEN for multiple instances). Behind a proxy, every client shares the proxy's address. |
| Concurrent identical deliveries | A serialization conflict (40001/23505) wrote nothing and is retried (up to 3 times) inside the service. The advisory-locked check then returns the documented duplicate (200) or `DELIVERY_REPLAY` (409). |
| Confusing a user session with a CI sender | Requests with `Authorization` or `Cookie` headers are refused. The browser proxy has no route to `/v1/ci/...`. |
| Tampering after storage | No application role has UPDATE, DELETE or TRUNCATE on `navyix_ci.delivery`. A trigger refuses UPDATE for every role, including the superuser. Rows are removed only by the operator organization purge. |
| Master key rotation or drift | A stored fingerprint that no longer matches the derived key returns 401 and logs `CI_KEY_DRIFT` (no key material). Owners re-register sources after a rotation. |
| Over-trusting the app role in the machine commands | `ingest.lookup` returns only build IDs, digests, environments, commits, build times and test-case IDs/revisions, never the whole workflow document. `ingest` recomputes the payload digest and size from the exact body text, derives the run/build/artifact/environment columns from it, and refuses a `signedAt` more than 5 minutes from the database clock. |
| Privilege escalation through the database | Runtime access goes only through `navyix_ci.execute` (SECURITY DEFINER, owned by NOLOGIN `navyix_ci_executor`, `search_path=pg_catalog,pg_temp`, `row_security=on`). Forced RLS applies to all three tables. Management needs OWNER/ADMIN in both the organization and the project, checked before any idempotent replay. |

Residual risks:
- The application role can call the machine commands of the guarded function directly. The signature check
  lives in the API process, as with every other API-side check.
- Registration existence is not hidden from timing analysis. Registration IDs are random v4 UUIDs.

## Readiness honesty

User-imported reports and CI deliveries behave the same way: a passing result for the exact target makes the
criterion Met, and the assessment can be Ready. Neither is independent today. Wherever such evidence contributes:

- each Met test criterion has `independentlyVerified: false`;
- its reason says "NOT independently verified" (CI) or "Provenance is not independently verified" (import);
- the assessment has `independentlyVerified: false`, an `evidenceTrust` ending in "not independently verified",
  and a `verificationNotice`;
- the readiness view shows the notice as a warning next to the decision banner.

The UI never labels a delivery "verified": matched deliveries show "Matched · not independently verified", and
the drawer says the sender signature authenticates the sender only.

## Data and lifecycle

- Tables: `navyix_ci.registration`, `navyix_ci.delivery` and `navyix_ci.request` (idempotency receipts), all in
  migration `202611140012_ci_evidence`.
- Organization usage reports `ciDeliveries`.
- The organization export includes the `ciDeliveries` (paged) and `ciRegistrations` sections, without nonces or
  fingerprints.
- The operator purge (`apps/api/scripts/process-deletion-request.mjs`) deletes the three tables child-first. A
  user referenced by a CI registration is not treated as orphaned.
- Member erasure: registrations keep only user IDs, with no email or free text. The registered-by column shows
  the erasure pseudonym through `navyix_lifecycle.member_email`. The erasure receipt counts the member's CI
  registrations. Delivery provenance is never rewritten.

## Known limits

- The 1000-delivery-per-project cap has no cleanup path short of organization deletion (deliveries are immutable).
- Rate limits are per API process and are not shared between instances.

## NOT PROVEN

- Any real CI provider (GitHub Actions, GitLab and others), GitHub webhooks, internet-facing delivery, TLS
  termination and proxy behaviour.
- Independent evidence: no source is marked independent, so readiness never reports independent CI evidence.
- Shared or distributed rate limits and quotas across API instances, and throughput at scale.
- Master-key rotation procedures and key storage in a secrets manager.
- Reconciliation of late or out-of-order deliveries beyond "latest `executedAt` wins" and re-association at read
  time.
- Inclusion of CI deliveries in saved assessment snapshots.
