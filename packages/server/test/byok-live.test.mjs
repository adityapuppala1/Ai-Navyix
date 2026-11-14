import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { AiAssistService, PrismaAiRepository } from '../src/ai-assist.mjs';
import { aiConfig } from '../src/ai-providers.mjs';
import { ByokService, PrismaByokRepository } from '../src/ai-byok-service.mjs';
import { WorkflowService } from '../src/service.mjs';
import { PrismaWorkflowRepository } from '../src/repository.mjs';
import { PrismaLifecycleRepository } from '../src/lifecycle.mjs';
import { processDeletion } from '../../../apps/api/scripts/process-deletion-request.mjs';
const strict = process.env.NAVYIX_REQUIRE_INTEGRATION === '1';
const live = process.env.NAVYIX_TEST_DB_CONFIRM === 'disposable' && process.env.NAVYIX_TEST_ADMIN_URL && process.env.NAVYIX_TEST_DATABASE_URL;
const require = createRequire(new URL('../../../apps/api/package.json', import.meta.url));
const SECRET = 'sk-live-test-only-not-a-real-key-QRST';

/** MOCK Ollama (documented /api/tags and /api/chat shapes) on 127.0.0.1, reached through the local allowlist. */
async function mockOllama() {
  const seen = [], state = { beforeReply: null, promptTokens: 812, evalTokens: 41 };
  const server = createServer((req, res) => { let raw = ''; req.on('data', c => { raw += c; }); req.on('end', async () => {
    seen.push({ url: req.url, body: raw ? JSON.parse(raw) : null });
    // Optional hook runs while the provider call is in flight (e.g. access revoked mid-run).
    if (req.url === '/api/chat' && state.beforeReply) await state.beforeReply();
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'llama3.2:latest', model: 'llama3.2:latest' }] }));
    res.end(JSON.stringify({ model: 'llama3.2:latest', message: { role: 'assistant', content: '{"suggestions":[],"limitations":"MOCK provider"}' }, done: true, done_reason: 'stop', prompt_eval_count: state.promptTokens, eval_count: state.evalTokens }));
  }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${server.address().port}`, seen, state, close: () => new Promise(r => server.close(r)) };
}

test('live PostgreSQL BYOK: sealed keys, tenant isolation, approval binding, usage rows, immutability, export and purge', {
  skip: !live && !strict ? 'Disposable PostgreSQL unavailable; BYOK SQL NOT executed' : false
}, async t => {
  assert.ok(live, 'Use only a migrated disposable database.');
  const { PrismaClient } = require('@prisma/client');
  const admin = new PrismaClient({ datasourceUrl: process.env.NAVYIX_TEST_ADMIN_URL }), db = new PrismaClient({ datasourceUrl: process.env.NAVYIX_TEST_DATABASE_URL });
  const mock = await mockOllama();
  const suffix = randomUUID().slice(0, 8), issuer = `https://byok-${suffix}.example`;
  const orgs = [randomUUID(), randomUUID()], slugs = [`byok-a-${suffix}`, `byok-b-${suffix}`];
  const [owner, adminUser, contributor, viewer, foreign] = Array.from({ length: 5 }, () => randomUUID());
  const p = id => ({ issuer, subject: id });
  const config = aiConfig({ NAVYIX_AI_ENABLED: 'true', NAVYIX_API_ENABLED: 'true', NAVYIX_AI_PROVIDER: 'byok', NODE_ENV: 'test',
    NAVYIX_AI_KEY_ENCRYPTION_KEY: randomBytes(32).toString('base64url'), NAVYIX_AI_LOCAL_ENDPOINTS: mock.origin });
  const byokRepo = new PrismaByokRepository(db), byok = new ByokService(byokRepo, { config: config.byok });
  const ai = new AiAssistService(new PrismaAiRepository(db), { config, provider: null, byok });
  const workflow = new WorkflowService(new PrismaWorkflowRepository(db));
  try {
    await byokRepo.assertRuntime();
    for (const id of [owner, adminUser, contributor, viewer, foreign]) await admin.user.create({ data: { id, oidcIssuer: issuer, oidcSubject: id, email: `${id}@example.test` } });
    for (const [i, id] of orgs.entries()) await admin.organization.create({ data: { id, name: `BYOK ${i}`, slug: slugs[i] } });
    for (const [userId, role] of [[owner, 'OWNER'], [adminUser, 'ADMIN'], [contributor, 'CONTRIBUTOR'], [viewer, 'VIEWER']])
      await admin.membership.create({ data: { id: randomUUID(), orgId: orgs[0], userId, role } });
    await admin.membership.create({ data: { id: randomUUID(), orgId: orgs[1], userId: foreign, role: 'OWNER' } });
    const project = (await workflow.create(p(owner), orgs[0], { name: 'BYOK project', goal: 'Synthetic', owner: 'Synthetic owner', environment: 'staging' }, randomUUID())).projectId;
    for (const [userId, role] of [[adminUser, 'ADMIN'], [contributor, 'CONTRIBUTOR'], [viewer, 'VIEWER']]) await admin.projectMembership.create({ data: { orgId: orgs[0], projectId: project, userId, role } });
    await workflow.command(p(owner), orgs[0], project, { type: 'requirement.add', input: { title: 'Login lockout', acceptance: 'Must lock after 5 failed attempts within 60 seconds.', owner: 'Synthetic owner' }, expectedRevision: 1 }, randomUUID());

    let hosted, local, approvalId, firstRun;
    await t.test('owners and admins manage keys; viewers, contributors and other organizations cannot', async () => {
      hosted = (await byok.createCredential(p(owner), orgs[0], { provider: 'anthropic', label: 'Hosted', apiKey: SECRET }, randomUUID())).credentialId;
      local = (await byok.createCredential(p(adminUser), orgs[0], { provider: 'ollama', label: 'Local', settings: { baseUrl: mock.origin } }, randomUUID())).credentialId;
      const list = await byok.credentials(p(owner), orgs[0]);
      assert.deepEqual(list.credentials.map(c => c.keyHint).sort(), ['••••QRST', null].sort());
      assert.ok(!JSON.stringify(list).includes(SECRET) && !JSON.stringify(list).includes('ciphertext'));
      await assert.rejects(byok.credentials(p(viewer), orgs[0]), e => e.code === 'ROLE_FORBIDDEN');
      await assert.rejects(byok.credentials(p(contributor), orgs[0]), e => e.code === 'ROLE_FORBIDDEN');
      await assert.rejects(byok.credentials(p(foreign), orgs[0]), e => e.status === 404);
      assert.equal((await byok.credentials(p(foreign), orgs[1])).credentials.length, 0, 'tenant isolation');
      await assert.rejects(byok.createCredential(p(owner), orgs[0], { provider: 'ollama', settings: { baseUrl: 'http://169.254.169.254' } }, randomUUID()), e => e.code === 'ENDPOINT_REFUSED');
    });
    await t.test('the runtime role cannot read key columns; the database holds ciphertext only', async () => {
      await assert.rejects(db.$queryRawUnsafe('SELECT key_ciphertext FROM navyix_byok.credential'), /permission denied/);
      await assert.rejects(db.$queryRawUnsafe('SELECT count(*) FROM navyix_byok.usage'), /permission denied/);
      const [row] = await admin.$queryRawUnsafe('SELECT key_ciphertext,key_nonce,key_tag,key_hint FROM navyix_byok.credential WHERE id=$1::uuid', hosted);
      assert.ok(row.key_ciphertext && !row.key_ciphertext.includes(SECRET) && !row.key_ciphertext.includes('QRST') && row.key_hint === '••••QRST');
      const audits = await admin.auditEvent.findMany({ where: { orgId: orgs[0], action: { startsWith: 'ai.credential' } } });
      assert.equal(audits.length, 2); assert.ok(!JSON.stringify(audits).includes(SECRET) && !JSON.stringify(audits).includes(row.key_ciphertext));
    });
    await t.test('test connection reaches the allowlisted MOCK runtime and records a usage row', async () => {
      const r = await byok.testConnection(p(owner), orgs[0], local);
      assert.equal(r.ok, true); assert.equal(r.status, 200); assert.equal(r.models[0].id, 'llama3.2:latest');
      await byok.setDefaultModel(p(owner), orgs[0], local, { model: 'llama3.2:latest' }, randomUUID());
    });
    await t.test('a key alone never enables a run; an owner approval names the credential and exact model', async () => {
      const body = { projectId: project, sources: ['requirements'], purposes: ['gap_review'], provider: 'ollama', model: 'llama3.2:latest', region: 'local', retention: 'Local runtime; no retention', credentialId: local };

      await assert.rejects(ai.createApproval(p(adminUser), orgs[0], body, randomUUID()), e => e.code === 'ROLE_FORBIDDEN', 'approvals are owner-only, even for an admin with project access');
      await assert.rejects(ai.createApproval(p(owner), orgs[0], { ...body, provider: 'anthropic' }, randomUUID()), e => e.code === 'CREDENTIAL_UNAVAILABLE');
      await assert.rejects(ai.createApproval(p(foreign), orgs[1], { ...body, projectId: project }, randomUUID()), e => e.status === 404);
      approvalId = (await ai.createApproval(p(owner), orgs[0], body, randomUUID())).approvalId;
      const listed = await ai.approvals(p(owner), orgs[0], { projectId: project });
      assert.equal(listed.approvals[0].credentialId, local); assert.equal(listed.approvals[0].credentialState, 'active');
    });
    await t.test('a contributor run decrypts the key at call time, calls the MOCK once and writes a usage row', async () => {
      const before = mock.seen.filter(x => x.url === '/api/chat').length;
      const r = await ai.startRun(p(contributor), orgs[0], project, { purpose: 'gap_review', approvalId }, randomUUID());
      assert.equal(r.run.status, 'completed'); assert.equal(r.usageRecorded, true);
      assert.equal(mock.seen.filter(x => x.url === '/api/chat').length, before + 1);
      assert.equal(mock.seen.at(-1).body.model, 'llama3.2:latest');
      const usage = await byok.usage(p(owner), orgs[0], {});
      firstRun = r.run.id;
      const row = usage.rows.find(x => x.runId === r.run.id);
      assert.equal(row.inputTokens, 812); assert.equal(row.outputTokens, 41); assert.equal(row.httpStatus, 200); assert.equal(row.outcome, 'succeeded');
      assert.equal(row.estimatedCost, 0); assert.ok(row.latencyMs >= 0); assert.equal(row.finishReason, 'stop'); assert.equal(row.credentialId, local);
      await assert.rejects(byok.usage(p(viewer), orgs[0], {}), e => e.code === 'ROLE_FORBIDDEN');
      await assert.rejects(byok.usage(p(foreign), orgs[0], {}), e => e.status === 404);
      assert.equal((await byok.usage(p(foreign), orgs[1], {})).rows.length, 0, 'tenant isolation');
    });
    await t.test('202611140014: one usage row per run, bound to the approved provider, model and credential', async () => {
      const base = { projectId: project, purpose: 'gap_review', provider: 'ollama', model: 'llama3.2:latest', credentialId: local, runId: firstRun, local: true, usage: null, meta: { status: 200, latencyMs: 1 }, outcome: 'succeeded' };
      await assert.rejects(byok.usageRecorder.record(p(contributor), orgs[0], { ...base, model: 'other-model' }), e => e.status === 404, 'unapproved model');
      await assert.rejects(byok.usageRecorder.record(p(contributor), orgs[0], { ...base, credentialId: hosted }), e => e.status === 404, 'unapproved credential');
      await assert.rejects(byok.usageRecorder.record(p(contributor), orgs[0], base), e => e.code === 'CONFLICT', 'second row for the same run');
      const [{ n }] = await admin.$queryRawUnsafe('SELECT count(*)::int AS n FROM navyix_byok.usage WHERE run_id=$1::uuid', firstRun);
      assert.equal(n, 1);
      // The completion_failed outcome is accepted by the column check (connection-test path, owner).
      await byok.usageRecorder.record(p(owner), orgs[0], { projectId: null, purpose: 'connection_test', provider: 'ollama', model: 'llama3.2:latest', credentialId: local, local: true, usage: null, meta: {}, outcome: 'completion_failed', error: { code: 'RUN_COMPLETE_FAILED', message: 'x' } });
    });
    await t.test('a usage row is written even when project access is removed during the provider call', async () => {
      mock.state.beforeReply = () => admin.$executeRawUnsafe('UPDATE "ProjectMembership" SET active=false WHERE "orgId"=$1::uuid AND "projectId"=$2::uuid AND "userId"=$3::uuid', orgs[0], project, contributor);
      try {
        const r = await ai.startRun(p(contributor), orgs[0], project, { purpose: 'gap_review', approvalId }, randomUUID());
        assert.equal(r.run.status, 'revoked', 'the draft is discarded'); assert.equal(r.usageRecorded, true);
        const [row] = await admin.$queryRawUnsafe('SELECT outcome,input_tokens,http_status FROM navyix_byok.usage WHERE run_id=$1::uuid', r.run.id);
        assert.deepEqual(row, { outcome: 'revoked', input_tokens: 812, http_status: 200 });
      } finally {
        mock.state.beforeReply = null;
        await admin.$executeRawUnsafe('UPDATE "ProjectMembership" SET active=true WHERE "orgId"=$1::uuid AND "projectId"=$2::uuid AND "userId"=$3::uuid', orgs[0], project, contributor);
      }
    });
    await t.test('absurd provider token counts are clamped and flagged, and the row is still written', async () => {
      Object.assign(mock.state, { promptTokens: 9e15, evalTokens: 5e12 });
      try {
        const r = await ai.startRun(p(contributor), orgs[0], project, { purpose: 'gap_review', approvalId }, randomUUID());
        assert.equal(r.usageRecorded, true);
        const [row] = await admin.$queryRawUnsafe('SELECT input_tokens,output_tokens,values_clamped FROM navyix_byok.usage WHERE run_id=$1::uuid', r.run.id);
        assert.deepEqual(row, { input_tokens: 2147483647, output_tokens: 2147483647, values_clamped: true });
        // The clamped counts still count against the daily budget (bigint sums, no overflow): the next run is refused.
        await assert.rejects(ai.startRun(p(contributor), orgs[0], project, { purpose: 'gap_review', approvalId }, randomUUID()), e => e.code === 'BUDGET_EXCEEDED');
        // Test-only reset through the admin connection so the later subtests can run again.
        await admin.$executeRawUnsafe('UPDATE navyix_ai.run SET input_tokens=0,output_tokens=0 WHERE id=$1::uuid', r.run.id);
      } finally { Object.assign(mock.state, { promptTokens: 812, evalTokens: 41 }); }
    });
    await t.test('the function releases ciphertext only for a pending run under an approval naming the credential', async () => {
      const ask = (who, extra) => byokRepo.execute(p(who), 'credential.secret', orgs[0], { projectId: project, credentialId: local, ...extra }, null);
      const lastRun = (await admin.$queryRawUnsafe('SELECT id::text FROM navyix_ai.run WHERE org_id=$1::uuid ORDER BY created_at DESC LIMIT 1', orgs[0]))[0].id;
      await assert.rejects(ask(viewer, { runId: lastRun }), e => e.status === 404, 'viewer');
      await assert.rejects(ask(contributor, {}), e => e.status === 404, 'no run id');
      await assert.rejects(ask(contributor, { runId: lastRun }), e => e.status === 404, 'completed run');
      await assert.rejects(ask(contributor, { runId: randomUUID() }), e => e.status === 404, 'unknown run');
      await assert.rejects(byokRepo.execute(p(contributor), 'credential.secret', orgs[0], { credentialId: local, testOnly: true }, null), e => e.code === 'ROLE_FORBIDDEN', 'test path is owner/admin only');
      await assert.rejects(byokRepo.execute(p(foreign), 'credential.secret', orgs[0], { credentialId: local, testOnly: true }, null), e => e.status === 404);
    });
    await t.test('idempotency: a retried rotate replays; a reused key with a different secret on create is a conflict', async () => {
      const key = randomUUID();
      const first = await byok.rotateCredential(p(owner), orgs[0], hosted, { apiKey: `${SECRET}-rotated` }, key);
      assert.deepEqual(await byok.rotateCredential(p(owner), orgs[0], hosted, { apiKey: `${SECRET}-rotated` }, key), first);
      await assert.rejects(byok.rotateCredential(p(owner), orgs[0], hosted, { apiKey: `${SECRET}-different` }, key), e => e.code === 'CONFLICT');
      const ck = randomUUID();
      await byok.createCredential(p(owner), orgs[0], { provider: 'anthropic', label: 'Idem', apiKey: `${SECRET}-one` }, ck);
      await assert.rejects(byok.createCredential(p(owner), orgs[0], { provider: 'anthropic', label: 'Idem', apiKey: `${SECRET}-two` }, ck), e => e.code === 'CONFLICT');
      const [{ n }] = await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM navyix_byok.credential WHERE org_id=$1::uuid AND label='Idem'`, orgs[0]);
      assert.equal(n, 1);
      const receipts = JSON.stringify(await admin.$queryRawUnsafe('SELECT request_hash,result FROM navyix_byok.request WHERE org_id=$1::uuid', orgs[0]));
      assert.ok(!receipts.includes(SECRET));
    });
    await t.test('usage rows are immutable and carry the organization price when one is set', async () => {
      await assert.rejects(admin.$executeRawUnsafe('UPDATE navyix_byok.usage SET input_tokens=0 WHERE org_id=$1::uuid', orgs[0]), /immutable/);
      const [g] = await admin.$queryRawUnsafe(`SELECT has_table_privilege('navyix_runtime','navyix_byok.usage','UPDATE') u,has_table_privilege('navyix_runtime','navyix_byok.usage','DELETE') d,
        has_table_privilege('navyix_byok_executor','navyix_byok.usage','UPDATE') eu,has_table_privilege('navyix_byok_executor','navyix_byok.usage','DELETE') ed`);
      assert.deepEqual(g, { u: false, d: false, eu: false, ed: false });
      await byok.setPrice(p(owner), orgs[0], { provider: 'anthropic', model: 'claude-opus-5-5', input: 4, output: 20, source: 'https://platform.claude.com/docs/en/about-claude/pricing' }, randomUUID());
      await byok.usageRecorder.record(p(owner), orgs[0], { projectId: null, purpose: 'gap_review', provider: 'anthropic', model: 'claude-opus-5-5', credentialId: hosted, usage: { inputTokens: 1000000, outputTokens: 100000 }, meta: { status: 200, latencyMs: 5 }, outcome: 'succeeded' });
      const row = (await byok.usage(p(owner), orgs[0], { provider: 'anthropic' })).rows[0];
      assert.equal(row.estimatedCost, 6); assert.equal(row.currency, 'USD');
      // Usage history keeps its credential: a hard delete of a referenced credential row is refused (RESTRICT).
      await assert.rejects(admin.$executeRawUnsafe('DELETE FROM navyix_byok.credential WHERE id=$1::uuid', hosted), /usage_credential_fk|foreign key/i);
    });
    await t.test('disabling or deleting the credential, or revoking the approval, blocks the next run', async () => {
      await byok.changeCredential(p(owner), orgs[0], local, 'credential.disable', randomUUID());
      await assert.rejects(ai.startRun(p(contributor), orgs[0], project, { purpose: 'gap_review', approvalId }, randomUUID()), e => e.code === 'CREDENTIAL_UNAVAILABLE');
      await byok.changeCredential(p(owner), orgs[0], local, 'credential.enable', randomUUID());
      assert.equal((await ai.startRun(p(contributor), orgs[0], project, { purpose: 'gap_review', approvalId }, randomUUID())).run.status, 'completed');
      await ai.revokeApproval(p(owner), orgs[0], approvalId, {}, randomUUID());
      await assert.rejects(ai.startRun(p(contributor), orgs[0], project, { purpose: 'gap_review', approvalId }, randomUUID()), e => e.code === 'APPROVAL_UNAVAILABLE');
      await byok.changeCredential(p(owner), orgs[0], hosted, 'credential.delete', randomUUID());
      const [row] = await admin.$queryRawUnsafe('SELECT state,key_ciphertext,key_hint FROM navyix_byok.credential WHERE id=$1::uuid', hosted);
      assert.deepEqual(row, { state: 'deleted', key_ciphertext: null, key_hint: null });
    });
    await t.test('organization export has AI keys as metadata only, prices and usage rows', async () => {
      const doc = await new PrismaLifecycleRepository(db).exportDocument(p(owner), orgs[0], randomUUID());
      assert.equal(doc.aiCredentials.length, 3); assert.ok(doc.aiUsage.length >= 5); assert.equal(doc.aiPrices.length, 1);
      assert.ok(doc.aiUsage.every(r => typeof r.valuesClamped === 'boolean') && doc.aiUsage.some(r => r.valuesClamped === true), 'export carries valuesClamped');
      const text = JSON.stringify(doc);
      assert.ok(!text.includes(SECRET) && !/key_?ciphertext|key_?nonce|key_?tag|keyHint|QRST/i.test(text));
    });
    await t.test('operator purge removes the organization’s BYOK rows and keeps the other tenant', async () => {
      await byok.createCredential(p(foreign), orgs[1], { provider: 'anthropic', label: 'Other', apiKey: SECRET }, randomUUID());
      const request = (await admin.$queryRawUnsafe(`INSERT INTO navyix_lifecycle.deletion_request(id,org_id,state,reason,requested_by,requested_at)
        VALUES(gen_random_uuid(),$1::uuid,'requested','test',$2::uuid,now()) RETURNING id::text`, orgs[0], owner))[0].id;
      const done = await processDeletion(admin, { request, execute: true, confirmSlug: slugs[0], allowEarly: true }, { confirmOrg: orgs[0] });
      assert.equal(done.deleted['navyix_byok.credential'], 3); assert.ok(done.deleted['navyix_byok.usage'] >= 3);
      assert.equal((await admin.$queryRawUnsafe('SELECT count(*)::int AS n FROM navyix_byok.credential WHERE org_id=$1::uuid', orgs[1]))[0].n, 1);
    });
  } finally {
    await mock.close();
    try {
      for (const sql of ['DELETE FROM navyix_byok.usage WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_byok.request WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM navyix_byok.price WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_ai.decision WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_ai.run WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM navyix_ai.request WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_ai.approval WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM navyix_byok.credential WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_lifecycle.deletion_request WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM public."WorkflowSnapshot" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."WorkflowCommand" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."WorkflowState" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."ProjectMembership" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."Project" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."AuditEvent" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."Membership" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."Organization" WHERE id=ANY($1::uuid[])']) await admin.$executeRawUnsafe(sql, orgs);
      await admin.user.deleteMany({ where: { oidcIssuer: issuer } });
    } finally { await db.$disconnect(); await admin.$disconnect(); }
  }
});
