import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { CiEvidenceService, PrismaCiRepository, ciConfig, signDelivery } from '../src/ci-evidence.mjs';
import { WorkflowService } from '../src/service.mjs';
import { PrismaWorkflowRepository } from '../src/repository.mjs';
import { PrismaLifecycleRepository } from '../src/lifecycle.mjs';
import { processDeletion } from '../../../apps/api/scripts/process-deletion-request.mjs';
const strict = process.env.NAVYIX_REQUIRE_INTEGRATION === '1';
const live = process.env.NAVYIX_TEST_DB_CONFIRM === 'disposable' && process.env.NAVYIX_TEST_ADMIN_URL && process.env.NAVYIX_TEST_DATABASE_URL;
const require = createRequire(new URL('../../../apps/api/package.json', import.meta.url));
test('live PostgreSQL CI evidence: signed ingestion, tenant isolation, replay, immutability, readiness, lifecycle and purge', {
  skip: !live && !strict ? 'Disposable PostgreSQL unavailable; CI evidence SQL NOT executed' : false
}, async t => {
  assert.ok(live, 'Use only a migrated disposable database.');
  const { PrismaClient } = require('@prisma/client');
  const admin = new PrismaClient({ datasourceUrl: process.env.NAVYIX_TEST_ADMIN_URL }), db = new PrismaClient({ datasourceUrl: process.env.NAVYIX_TEST_DATABASE_URL });
  const suffix = randomUUID().slice(0, 8), issuer = `https://ci-${suffix}.example`;
  const orgs = [randomUUID(), randomUUID()], slugs = [`ci-a-${suffix}`, `ci-b-${suffix}`];
  const [owner, viewer, foreign] = Array.from({ length: 3 }, () => randomUUID());
  const p = id => ({ issuer, subject: id });
  const config = ciConfig({ NAVYIX_CI_EVIDENCE_ENABLED: 'true', NAVYIX_API_ENABLED: 'true', NAVYIX_CI_SOURCE: 'fake-lab', NAVYIX_CI_SIGNING_KEY: randomBytes(32).toString('base64url'), NODE_ENV: 'test' });
  const repo = new PrismaCiRepository(db), ci = new CiEvidenceService(repo, { config });
  const workflow = new WorkflowService(new PrismaWorkflowRepository(db), { ciEvidence: ci });
  const digest = `sha256:${'b'.repeat(64)}`, sha = 'a'.repeat(40);
  const deliver = (orgId, registrationId, secret, body, deliveryId = randomUUID(), timestamp = Math.floor(Date.now() / 1000)) => {
    const bytes = Buffer.from(JSON.stringify(body));
    return ci.ingest({ orgId, registrationId, body: bytes, headers: { 'x-navyix-delivery': deliveryId, 'x-navyix-timestamp': String(timestamp),
      'x-navyix-signature': signDelivery(secret, { timestamp, deliveryId, body: bytes }) } });
  };
  try {
    await repo.assertRuntime();
    for (const id of [owner, viewer, foreign]) await admin.user.create({ data: { id, oidcIssuer: issuer, oidcSubject: id, email: `${id}@example.test` } });
    for (const [i, id] of orgs.entries()) await admin.organization.create({ data: { id, name: `CI ${i}`, slug: slugs[i] } });
    await admin.membership.create({ data: { id: randomUUID(), orgId: orgs[0], userId: owner, role: 'OWNER' } });
    await admin.membership.create({ data: { id: randomUUID(), orgId: orgs[0], userId: viewer, role: 'VIEWER' } });
    await admin.membership.create({ data: { id: randomUUID(), orgId: orgs[1], userId: foreign, role: 'OWNER' } });
    const project = (await workflow.create(p(owner), orgs[0], { name: 'CI project', goal: 'Synthetic CI evidence', owner: 'Owner', environment: 'staging' }, randomUUID())).projectId;
    const foreignProject = (await workflow.create(p(foreign), orgs[1], { name: 'Other', goal: 'Other tenant', owner: 'Owner', environment: 'staging' }, randomUUID())).projectId;
    await admin.projectMembership.create({ data: { orgId: orgs[0], projectId: project, userId: viewer, role: 'VIEWER' } });
    let revision = 1;
    const command = async (type, input) => { revision = (await workflow.command(p(owner), orgs[0], project, { type, input, expectedRevision: revision }, randomUUID())).revision; };
    await command('requirement.add', { title: 'One-time code', acceptance: 'Reuse is rejected.', owner: 'Owner' });
    await command('requirement.review', { id: 'REQ-001', expectedRevision: 1 });
    await command('design.add', { title: 'Hash codes', decision: 'Store hashes.', requirementIds: ['REQ-001'] });
    await command('design.review', { id: 'DSN-001' });
    await command('build.add', { label: 'candidate', commitSha: sha, artifactDigest: digest, status: 'succeeded' });
    await command('test.add', { title: 'Reject reuse', requirementId: 'REQ-001', steps: 'Submit twice.', expected: 'Rejected.' });
    await new Promise(r => setTimeout(r, 20));
    const body = (over = {}) => ({ schemaVersion: 1, kind: 'navyix-ci-test-results', runId: `fake-${randomUUID().slice(0, 8)}`, buildId: 'BLD-001', artifactDigest: digest,
      environment: 'staging', commitSha: sha, executedAt: new Date().toISOString(), results: [{ testCaseId: 'TST-001', testCaseRevision: 1, status: 'passed' }], ...over });

    let reg, secret, createKey;
    await t.test('only an organization+project owner/admin registers a source; replay re-shows the same key; other tenants are refused', async () => {
      await assert.rejects(ci.createRegistration(p(viewer), orgs[0], project, { label: 'x' }, randomUUID()), e => e.code === 'ROLE_FORBIDDEN');
      await assert.rejects(ci.createRegistration(p(foreign), orgs[0], project, { label: 'x' }, randomUUID()), e => e.status === 404);
      await assert.rejects(ci.createRegistration(p(foreign), orgs[1], project, { label: 'x' }, randomUUID()), e => e.status === 404);
      const key = randomUUID(), created = await ci.createRegistration(p(owner), orgs[0], project, { label: 'Lab runner' }, key);
      reg = created.registrationId; secret = created.signingSecret; createKey = key;
      assert.deepEqual(await ci.createRegistration(p(owner), orgs[0], project, { label: 'Lab runner' }, key), created);
      const [row] = await admin.$queryRawUnsafe('SELECT key_nonce,key_fingerprint FROM navyix_ci.registration WHERE id=$1::uuid', reg);
      assert.notEqual(row.key_fingerprint, secret); assert.ok(!JSON.stringify(row).includes(secret), 'the signing key is never stored');
      const audit = await admin.auditEvent.findMany({ where: { orgId: orgs[0], action: 'ci.registration.create' } });
      assert.equal(audit.length, 1); assert.ok(!JSON.stringify(audit).includes(secret));
      assert.equal((await ci.registrations(p(viewer), orgs[0], project)).canManage, false);
    });
    let recordId;
    await t.test('a signed matching delivery is stored once with provenance; a reused delivery ID with another payload is refused', async () => {
      const deliveryId = randomUUID(), payload = body();
      const first = await deliver(orgs[0], reg, secret, payload, deliveryId);
      assert.equal(first.duplicate, false); assert.equal(first.association, 'matched'); assert.equal(first.projectId, project);
      recordId = first.recordId;
      assert.equal((await deliver(orgs[0], reg, secret, payload, deliveryId)).duplicate, true);
      await assert.rejects(deliver(orgs[0], reg, secret, body(), deliveryId), e => e.code === 'DELIVERY_REPLAY');
      await assert.rejects(deliver(orgs[0], reg, secret, body(), randomUUID(), Math.floor(Date.now() / 1000) - 600), e => e.code === 'SIGNATURE_EXPIRED');
      const [row] = await admin.$queryRawUnsafe('SELECT * FROM navyix_ci.delivery WHERE id=$1::uuid', recordId);
      assert.equal(row.org_id, orgs[0]); assert.equal(row.project_id, project); assert.equal(row.delivery_id, deliveryId); assert.equal(row.source, 'fake-lab');
      assert.match(row.payload_sha256, /^sha256:[a-f0-9]{64}$/); assert.ok(row.received_at instanceof Date); assert.equal(row.signature_verified, true);
      assert.equal(await admin.auditEvent.count({ where: { orgId: orgs[0], action: 'ci.delivery.ingest', actorId: null } }), 1);
      const unmatched = await deliver(orgs[0], reg, secret, body({ artifactDigest: `sha256:${'d'.repeat(64)}` }));
      assert.equal(unmatched.association, 'unmatched');
    });
    await t.test('tenant isolation: another organization can neither inject into nor read this project', async () => {
      await assert.rejects(deliver(orgs[1], reg, secret, body()), e => e.status === 401 && e.code === 'SIGNATURE_INVALID');
      const b = await ci.createRegistration(p(foreign), orgs[1], foreignProject, { label: 'Other' }, randomUUID());
      await assert.rejects(deliver(orgs[0], b.registrationId, b.signingSecret, body()), e => e.status === 401, 'B registration cannot be used under A');
      await assert.rejects(deliver(orgs[0], reg, b.signingSecret, body()), e => e.status === 401, 'B key cannot sign for A');
      await assert.rejects(ci.deliveries(p(foreign), orgs[0], project), e => e.status === 404);
      await assert.rejects(ci.deliveries(p(foreign), orgs[1], project), e => e.status === 404);
      await assert.rejects(ci.delivery(p(foreign), orgs[1], foreignProject, recordId), e => e.status === 404);
      assert.equal((await ci.deliveries(p(foreign), orgs[1], foreignProject)).deliveries.length, 0);
      assert.equal((await ci.deliveries(p(viewer), orgs[0], project)).deliveries.length, 2, 'project viewers read deliveries');
      const raw = await db.$transaction(async tx => {
        await tx.$queryRawUnsafe("SELECT set_config('navyix.issuer',$1,true),set_config('navyix.subject',$2,true),set_config('navyix.org_id',$3,true)", issuer, foreign, orgs[0]);
        return tx.$queryRawUnsafe('SELECT navyix_ci.execute($1,$2::uuid,$3::jsonb,NULL) AS r', 'deliveries', orgs[0], JSON.stringify({ projectId: project })).catch(e => e);
      }).catch(e => e);
      assert.ok(raw instanceof Error, 'guarded function refuses a non-member');
    });
    await t.test('immutability and least privilege: no UPDATE for anyone, runtime cannot read tables or assume the executor', async () => {
      await assert.rejects(admin.$executeRawUnsafe(`UPDATE navyix_ci.delivery SET association='matched' WHERE id=$1::uuid`, recordId), /immutable|NXC09/);
      for (const table of ['registration', 'delivery', 'request']) await assert.rejects(db.$queryRawUnsafe(`SELECT * FROM navyix_ci.${table}`));
      await assert.rejects(db.$executeRawUnsafe('DELETE FROM navyix_ci.delivery'));
      await assert.rejects(db.$executeRawUnsafe('TRUNCATE navyix_ci.delivery'));
      await assert.rejects(db.$executeRawUnsafe(`INSERT INTO navyix_ci.delivery(id) VALUES (gen_random_uuid())`));
      await assert.rejects(db.$executeRawUnsafe('SET ROLE navyix_ci_executor'));
      const [grants] = await admin.$queryRawUnsafe(`SELECT has_table_privilege('navyix_ci_executor','navyix_ci.delivery','UPDATE') AS upd,
        has_table_privilege('navyix_ci_executor','navyix_ci.delivery','DELETE') AS del, has_table_privilege('navyix_runtime','navyix_ci.delivery','SELECT') AS rt,
        (SELECT relforcerowsecurity FROM pg_class WHERE oid='navyix_ci.delivery'::regclass) AS forced`);
      assert.deepEqual(grants, { upd: false, del: false, rt: false, forced: true });
    });
    await t.test('readiness cites the delivery with provenance and never as independent evidence', async () => {
      const a = await workflow.assess(p(viewer), orgs[0], project, { stage: 'release', buildId: 'BLD-001' });
      assert.equal(a.status, 'Ready');
      const c = a.criteria.find(x => x.key === 'test:TST-001');
      assert.match(c.reason, /FAKE LAB SOURCE.*not independent/);
      assert.equal(c.evidence[0].provenanceDetail.independent, false); assert.equal(c.evidence[0].provenanceDetail.source, 'fake-lab');
      assert.match(c.evidence[0].provenanceDetail.payloadSha256, /^sha256:/);
      assert.deepEqual(a.ciEvidence, { considered: 1, cited: 1, independent: false });
      const other = await workflow.assess(p(foreign), orgs[1], foreignProject, { stage: 'release' });
      assert.equal(other.ciEvidence.considered, 0);
    });
    await t.test('organization export includes CI deliveries and registrations without key material', async () => {
      const doc = await new PrismaLifecycleRepository(db).exportDocument(p(owner), orgs[0], randomUUID());
      assert.equal(doc.ciDeliveries.length, 2); assert.equal(doc.ciRegistrations.length, 1);
      assert.ok(!JSON.stringify(doc).includes('key_nonce') && !JSON.stringify(doc).includes('keyNonce') && !JSON.stringify(doc).includes('keyFingerprint'));
      assert.ok(!JSON.stringify(doc).includes(secret));
    });
    await t.test('concurrent identical deliveries: one stored, the other the documented duplicate; same ID with another body is refused', async () => {
      const deliveryId = randomUUID(), payload = body();
      const both = await Promise.all([deliver(orgs[0], reg, secret, payload, deliveryId), deliver(orgs[0], reg, secret, payload, deliveryId)]);
      assert.deepEqual(both.map(r => r.duplicate).sort(), [false, true]);
      assert.equal(both[0].recordId, both[1].recordId);
      const other = randomUUID();
      const race = await Promise.allSettled([deliver(orgs[0], reg, secret, body(), other), deliver(orgs[0], reg, secret, body(), other)]);
      assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
      assert.equal(race.find(r => r.status === 'rejected').reason.code, 'DELIVERY_REPLAY');
      assert.equal((await admin.$queryRawUnsafe('SELECT count(*)::int AS n FROM navyix_ci.delivery WHERE delivery_id = ANY($1::uuid[])', [deliveryId, other]))[0].n, 2);
    });
    await t.test('the app role gets only association fields from lookup, and ingest re-derives digest, size and checks signedAt itself', async () => {
      const run = (command, payload) => db.$transaction(async tx => {
        await tx.$queryRawUnsafe("SELECT set_config('navyix.issuer','',true),set_config('navyix.subject','',true),set_config('navyix.org_id',$1,true)", orgs[0]);
        return (await tx.$queryRawUnsafe('SELECT navyix_ci.execute($1,$2::uuid,$3::jsonb,NULL) AS r', command, orgs[0], JSON.stringify(payload)))[0].r;
      });
      const lookup = await run('ingest.lookup', { registrationId: reg });
      assert.deepEqual(Object.keys(lookup.project).sort(), ['builds', 'testCases']);
      assert.deepEqual(Object.keys(lookup.project.builds[0]).sort(), ['artifactDigest', 'builtAt', 'commitSha', 'environment', 'id']);
      assert.ok(!JSON.stringify(lookup).includes('One-time code'), 'no requirement text');
      const raw = JSON.stringify(body()), digest = 'sha256:' + (await import('node:crypto')).createHash('sha256').update(raw).digest('hex');
      const base = { registrationId: reg, deliveryId: randomUUID(), signedAt: new Date().toISOString(), payloadSha256: digest, signatureVerified: true,
        projectRevision: 1, association: 'matched', reasons: [], raw };
      await assert.rejects(run('ingest', { ...base, signedAt: new Date(Date.now() - 600_000).toISOString() }), /Invalid delivery|22023/);
      await assert.rejects(run('ingest', { ...base, payloadSha256: 'sha256:' + '0'.repeat(64) }), /Invalid delivery|22023/);
      await assert.rejects(run('ingest', { ...base, raw: raw + ' ' }), /Invalid delivery|22023/, 'digest is recomputed from the stored text');
      const ok = await run('ingest', base);
      const [row] = await admin.$queryRawUnsafe('SELECT payload_bytes,run_id,payload_sha256 FROM navyix_ci.delivery WHERE id=$1::uuid', ok.recordId);
      assert.deepEqual(row, { payload_bytes: Buffer.byteLength(raw), run_id: JSON.parse(raw).runId, payload_sha256: digest });
    });
    await t.test('revocation stops ingestion, removes the source from readiness (still listed as revoked) and ends key replay', async () => {
      assert.ok((await workflow.assess(p(owner), orgs[0], project, { stage: 'release', buildId: 'BLD-001' })).ciEvidence.considered >= 1);
      await ci.revokeRegistration(p(owner), orgs[0], project, reg, {}, randomUUID());
      await assert.rejects(deliver(orgs[0], reg, secret, body()), e => e.status === 401);
      const after = await workflow.assess(p(owner), orgs[0], project, { stage: 'release', buildId: 'BLD-001' });
      assert.equal(after.ciEvidence.considered, 0); assert.notEqual(after.status, 'Ready');
      const listed = (await ci.deliveries(p(owner), orgs[0], project)).deliveries;
      assert.ok(listed.length >= 2 && listed.every(d => d.registrationState === 'revoked'));
      const replay = await ci.createRegistration(p(owner), orgs[0], project, { label: 'Lab runner' }, createKey);
      assert.equal(replay.signingSecret, undefined); assert.equal(replay.signingSecretAvailable, false); assert.equal(replay.state, 'revoked');
      await assert.rejects(ci.revokeRegistration(p(owner), orgs[0], project, reg, {}, randomUUID()), e => e.code === 'INVALID_TRANSITION');
    });
    await t.test('operator purge removes the organization’s CI rows and keeps the other tenant', async () => {
      const request = (await admin.$queryRawUnsafe(`INSERT INTO navyix_lifecycle.deletion_request(id,org_id,state,reason,requested_by,requested_at)
        VALUES(gen_random_uuid(),$1::uuid,'requested','test',$2::uuid,now()) RETURNING id::text`, orgs[0], owner))[0].id;
      const done = await processDeletion(admin, { request, execute: true, confirmSlug: slugs[0], allowEarly: true }, { confirmOrg: orgs[0] });
      assert.equal(done.deleted['navyix_ci.delivery'], 5); assert.equal(done.deleted['navyix_ci.registration'], 1);
      assert.equal((await admin.$queryRawUnsafe('SELECT count(*)::int AS n FROM navyix_ci.registration WHERE org_id=$1::uuid', orgs[1]))[0].n, 1);
    });
  } finally {
    try {
      for (const sql of ['DELETE FROM navyix_ci.delivery WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_ci.request WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM navyix_ci.registration WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_lifecycle.deletion_request WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM public."WorkflowSnapshot" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."WorkflowCommand" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."WorkflowState" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."ProjectMembership" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."Project" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."AuditEvent" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."Membership" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."Organization" WHERE id=ANY($1::uuid[])']) await admin.$executeRawUnsafe(sql, orgs);
      await admin.user.deleteMany({ where: { oidcIssuer: issuer } });
    } finally { await db.$disconnect(); await admin.$disconnect(); }
  }
});
