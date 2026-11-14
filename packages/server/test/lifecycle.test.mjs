import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { LifecycleService, lifecycleError, PrismaLifecycleRepository, EXPORT_MAX_BYTES, EXPORT_SECTIONS, EXPORT_TIMEOUT_MS } from '../src/lifecycle.mjs';
const org = '11111111-1111-4111-8111-111111111111', user = '22222222-2222-4222-8222-222222222222', key = '33333333-3333-4333-8333-333333333333';
const principal = { issuer: 'https://issuer.test', subject: 'owner', email: 'spoof@example.com', role: 'OWNER' };
function fixture() {
  const calls = [];
  const repository = { execute: async (...args) => { calls.push(args); return { ok: true }; },
    exportDocument: async (...args) => { calls.push([args[0], 'export.document', args[1], {}, args[2]]); return { ok: true }; } };
  return { calls, service: new LifecycleService(repository) };
}
test('only the verified issuer/subject reaches the repository; browser email/role claims are dropped', async () => {
  const { calls, service } = fixture();
  await service.usage(principal, org.toUpperCase());
  assert.deepEqual(calls[0][0], { issuer: principal.issuer, subject: principal.subject });
  assert.equal(calls[0][2], org);
  await assert.rejects(service.usage({ issuer: '', subject: 'x' }, org), e => e.status === 401);
  await assert.rejects(service.usage(null, org), e => e.status === 401);
});
test('member changes require a known action, an integer revision and a request ID, with a stable request hash', async () => {
  const { calls, service } = fixture();
  await service.changeMember(principal, org, user, 'suspend', { expectedRevision: 0 }, key);
  await service.changeMember(principal, org, user, 'suspend', { expectedRevision: 0 }, key);
  assert.equal(calls[0][1], 'member.suspend'); assert.equal(calls[0][4], key);
  assert.match(calls[0][3].requestHash, /^[a-f0-9]{64}$/); assert.equal(calls[0][3].requestHash, calls[1][3].requestHash);
  await service.changeMember(principal, org, user, 'remove', { expectedRevision: 0 }, key);
  assert.notEqual(calls[2][3].requestHash, calls[0][3].requestHash);
  for (const bad of [{}, { expectedRevision: -1 }, { expectedRevision: 1.5 }, { expectedRevision: '1' }, { expectedRevision: 1, role: 'OWNER' }])
    await assert.rejects(service.changeMember(principal, org, user, 'suspend', bad, key), e => e.status === 400);
  await assert.rejects(service.changeMember(principal, org, user, 'promote', { expectedRevision: 0 }, key), e => e.status === 400);
  await assert.rejects(service.changeMember(principal, org, user, 'suspend', { expectedRevision: 0 }, 'nope'), e => e.status === 400);
  await assert.rejects(service.changeMember(principal, org, 'nope', 'suspend', { expectedRevision: 0 }, key), e => e.status === 400);
  assert.equal(calls.length, 3);
});
test('member listing bounds page size and cursor', async () => {
  const { calls, service } = fixture();
  await service.members(principal, org);
  assert.deepEqual(calls[0][3], { limit: 50, after: null });
  for (const options of [{ limit: 0 }, { limit: 51 }, { after: 'x' }, { other: 1 }]) await assert.rejects(service.members(principal, org, options), e => e.status === 400);
});
test('export takes an empty body; deletion request needs a bounded reason and the slug; cancel needs IDs', async () => {
  const { calls, service } = fixture();
  await service.exportOrganization(principal, org, {}, key);
  await assert.rejects(service.exportOrganization(principal, org, { orgId: org }, key), e => e.status === 400);
  await service.requestDeletion(principal, org, { reason: '  closing the pilot ', confirmSlug: 'acme-co' }, key);
  assert.equal(calls[1][3].reason, 'closing the pilot');
  for (const bad of [{ reason: '', confirmSlug: 'acme' }, { reason: 'x'.repeat(501), confirmSlug: 'acme' }, { reason: 'ok', confirmSlug: 'Bad Slug' }, { reason: 'ok' }, { reason: 'a\u0000b', confirmSlug: 'acme' }])
    await assert.rejects(service.requestDeletion(principal, org, bad, key), e => e.status === 400);
  await service.cancelDeletion(principal, org, user, {}, key);
  assert.equal(calls.at(-1)[1], 'deletion.cancel'); assert.equal(calls.at(-1)[3].deletionRequestId, user);
});
test('database SQLSTATEs map to stable non-leaking API errors', () => {
  const wrap = code => ({ code: 'P2010', meta: { code, message: 'secret detail postgres://u:p@h' } });
  const cases = { 42501: [404, 'NOT_FOUND'], 22023: [400, 'INVALID_INPUT'], NXL01: [409, 'LAST_OWNER'], NXL02: [409, 'SELF_CHANGE'],
    NXL03: [409, 'SOLE_PROJECT_ADMIN'], NXL04: [413, 'EXPORT_TOO_LARGE'], NXL05: [403, 'ROLE_FORBIDDEN'], NXL06: [409, 'INVALID_TRANSITION'], NXL07: [409, 'ERASURE_RECORDED'],
    40001: [409, 'CONFLICT'], 23505: [409, 'CONFLICT'] };
  for (const [code, [status, name]] of Object.entries(cases)) {
    const mapped = lifecycleError(wrap(code));
    assert.equal(mapped.status, status, code); assert.equal(mapped.code, name);
    assert.doesNotMatch(mapped.message, /secret|postgres/);
  }
  assert.equal(lifecycleError({ code: 'P2034' }).status, 409);
  assert.equal(lifecycleError(new Error('other')), null);
});
test('repository sets only transaction-local identity and calls the single guarded function', async () => {
  const statements = [];
  const tx = { $queryRawUnsafe: async (sql, ...values) => { statements.push({ sql, values }); return sql.includes('navyix_lifecycle.execute') ? [{ result: { ok: 1 } }] : [{}]; } };
  const prisma = { $transaction: async (fn, options) => { assert.equal(options.isolationLevel, 'Serializable'); return fn(tx); } };
  const result = await new PrismaLifecycleRepository(prisma).execute({ issuer: 'i', subject: 's' }, 'usage', org, {}, null);
  assert.deepEqual(result, { ok: 1 });
  assert.match(statements[0].sql, /set_config\('navyix.issuer',\$1,true\)/); assert.match(statements[0].sql, /set_config\('navyix.org_id',\$3,true\)/);
  assert.deepEqual(statements[1].values, ['usage', org, '{}', null]);
  const failing = { $transaction: async () => { throw { code: 'P2010', meta: { code: 'NXL01' } }; } };
  await assert.rejects(new PrismaLifecycleRepository(failing).execute({ issuer: 'i', subject: 's' }, 'member.remove', org, {}, key), e => e.code === 'LAST_OWNER');
});
test('runtime assertion refuses an unsafe or unmigrated database role', async () => {
  const repo = row => new PrismaLifecycleRepository({ $queryRawUnsafe: async () => [row] });
  await repo({ safe: true, isolated: true, nonowner: true, tables: 4, guarded: true }).assertRuntime();
  for (const bad of [{ safe: false }, { isolated: false }, { nonowner: false }, { tables: 3 }, { guarded: false }])
    await assert.rejects(repo({ safe: true, isolated: true, nonowner: true, tables: 4, guarded: true, ...bad }).assertRuntime());
});

const sql = await readFile(new URL('../../../apps/api/prisma/migrations/202611130008_customer_lifecycle/migration.sql', import.meta.url), 'utf8');
test('lifecycle migration: forced RLS, no runtime table grants, NOLOGIN definer owner, single EXECUTE grant', () => {
  assert.match(sql, /CREATE ROLE navyix_lifecycle_executor NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/);
  for (const table of ['member_status', 'deletion_request', 'request']) {
    assert.match(sql, new RegExp(`ALTER TABLE navyix_lifecycle\\.${table} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(`ALTER TABLE navyix_lifecycle\\.${table} FORCE ROW LEVEL SECURITY`));
  }
  assert.match(sql, /REVOKE ALL ON ALL TABLES IN SCHEMA navyix_lifecycle FROM PUBLIC,navyix_runtime/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION navyix_lifecycle\.execute\(text,uuid,jsonb,uuid\) TO navyix_runtime/);
  assert.match(sql, /SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET row_security=on/);
  assert.match(sql, /REVOKE CREATE ON SCHEMA navyix_lifecycle FROM navyix_lifecycle_executor/);
  assert.doesNotMatch(sql, /GRANT [^;]*navyix_lifecycle_executor TO/);
  assert.doesNotMatch(sql, /DELETE FROM|\bTRUNCATE\b|\bDROP\b|GRANT [^;]*\bDELETE\b/i, 'no destructive statement or grant in the self-service path');
  assert.doesNotMatch(sql, /token_hash'|'tokenHash'/, 'invitation token hashes are never exported');
});
test('lifecycle function: authorization before replay, last-owner before self, audit before receipt, project access only switched off', () => {
  const body = sql.slice(sql.indexOf('CREATE FUNCTION navyix_lifecycle.execute'));
  const authz = body.indexOf("member.role NOT IN ('OWNER','ADMIN')"), replay = body.indexOf('SELECT * INTO receipt');
  assert.ok(authz > 0 && replay > authz);
  assert.ok(body.indexOf("ERRCODE='NXL01'") < body.indexOf("ERRCODE='NXL02'"));
  assert.ok(body.lastIndexOf('INSERT INTO public."AuditEvent"') < body.indexOf('INSERT INTO navyix_lifecycle.request'));
  assert.match(sql, /lifecycle_access_update ON public."ProjectMembership"[\s\S]*?WITH CHECK \([^;]*AND NOT active\)/);
  assert.match(body, /command IN \('export','deletion.request','deletion.cancel'\) AND member.role<>'OWNER'/);
  assert.match(body, /FOR UPDATE;\s*ELSE|ELSE\s*SELECT \* INTO org FROM public."Organization" WHERE id=organization AND active FOR UPDATE/);
});

test('restore and ownership transfer use the member-change shape; erasure requests need a revision and a bounded reason', async () => {
  const { calls, service } = fixture();
  await service.changeMember(principal, org, user, 'restore', { expectedRevision: 3 }, key);
  await service.changeMember(principal, org, user, 'transfer-ownership', { expectedRevision: 0 }, key);
  assert.deepEqual(calls.map(c => c[1]), ['member.restore', 'ownership.transfer']);
  for (const bad of [{ expectedRevision: 0, role: 'OWNER' }, { expectedRevision: 0, userId: user }])
    await assert.rejects(service.changeMember(principal, org, user, 'transfer-ownership', bad, key), e => e.status === 400);
  await service.requestErasure(principal, org, user, { expectedRevision: 2, reason: '  left the company ' }, key);
  assert.equal(calls.at(-1)[1], 'erasure.request'); assert.equal(calls.at(-1)[3].reason, 'left the company'); assert.equal(calls.at(-1)[3].userId, user);
  assert.match(calls.at(-1)[3].requestHash, /^[a-f0-9]{64}$/);
  for (const bad of [{ expectedRevision: 2 }, { expectedRevision: 2, reason: '' }, { expectedRevision: 2, reason: 'x'.repeat(501) }, { reason: 'ok' },
    { expectedRevision: 2, reason: 'ok', email: 'x@y' }]) await assert.rejects(service.requestErasure(principal, org, user, bad, key), e => e.status === 400);
  await service.cancelErasure(principal, org, user, {}, key);
  assert.equal(calls.at(-1)[1], 'erasure.cancel'); assert.equal(calls.at(-1)[3].erasureRequestId, user);
  await assert.rejects(service.cancelErasure(principal, org, user, { userId: user }, key), e => e.status === 400);
});

// Paged export through the real repository code with a scripted database: header + pages in one transaction.
function pagedDatabase({ projects, pad, header = {} }) {
  const statements = [];
  const tx = { $queryRawUnsafe: async (sql, ...values) => {
    statements.push({ sql, values });
    if (!sql.includes('navyix_lifecycle.execute')) return [{}];
    const [command, , payloadText, requestId] = values, payload = JSON.parse(payloadText);
    if (command === 'export') return [{ result: { format: 'navyix-organization-export/2', exportedAt: '2026-11-14T00:00:00.000Z', requestId,
      organization: { id: org, slug: 'acme' }, invitations: [], deletionRequests: [], erasureRequests: [], auditEvents: [], limits: { storedBytes: 12000000 }, ...header } }];
    const rows = payload.section === 'projects' ? Array.from({ length: projects }, (_, i) => ({ id: `p${String(i).padStart(4, '0')}`, workflow: { pad } })) : [];
    const start = payload.after ? rows.findIndex(r => r.id === payload.after) + 1 : 0, items = rows.slice(start, start + payload.limit);
    return [{ result: { section: payload.section, items, next: items.length === payload.limit ? items.at(-1).id : null } }];
  } };
  const prisma = { $transaction: async (fn, options) => { statements.push({ options }); return fn(tx); } };
  return { statements, repo: new PrismaLifecycleRepository(prisma) };
}
test('export is assembled from pages in one transaction and can exceed the former 3.5 MB limit', async () => {
  const { statements, repo } = pagedDatabase({ projects: 9, pad: 'x'.repeat(500_000) });
  const doc = await repo.exportDocument({ issuer: 'i', subject: 's' }, org, key);
  const bytes = Buffer.byteLength(JSON.stringify(doc));
  assert.ok(bytes > 3_500_000, `document is ${bytes} bytes`);
  assert.equal(doc.projects.length, 9); assert.deepEqual(doc.projects.map(p => p.id), [...doc.projects.map(p => p.id)].sort());
  assert.equal(doc.format, 'navyix-organization-export/2'); assert.equal(doc.requestId, key); assert.equal(doc.limits.documentBytes, EXPORT_MAX_BYTES);
  assert.equal(statements.filter(x => x.options).length, 1, 'exactly one transaction');
  const options = statements.find(x => x.options).options;
  assert.equal(options.isolationLevel, 'Serializable');
  assert.equal(options.timeout, EXPORT_TIMEOUT_MS); assert.ok(EXPORT_TIMEOUT_MS <= 50000, 'shorter than the 60 s browser-boundary export deadline');
  const commands = statements.filter(x => x.sql?.includes('navyix_lifecycle.execute')).map(x => [x.values[0], JSON.parse(x.values[2]).section ?? null]);
  assert.deepEqual(commands[0], ['export', null], 'the audited header comes first');
  assert.equal(commands.filter(([c, sct]) => c === 'export.page' && sct === 'projects').length, Math.ceil(9 / EXPORT_SECTIONS.find(([n]) => n === 'projects')[1]) + (9 % 4 === 0 ? 1 : 0));
  assert.ok(statements.filter(x => x.sql?.includes('navyix_lifecycle.execute')).every(x => x.values[3] === key), 'every page carries the export request ID');
});
test('export above the self-service ceiling is refused with 413 inside the transaction; malformed pages are refused', async () => {
  const { repo } = pagedDatabase({ projects: 40, pad: 'x'.repeat(500_000) });
  await assert.rejects(repo.exportDocument({ issuer: 'i', subject: 's' }, org, key), e => e.status === 413 && e.code === 'EXPORT_TOO_LARGE');
  const forged = pagedDatabase({ projects: 1, pad: 'x', header: { requestId: '44444444-4444-4444-8444-444444444444' } });
  await assert.rejects(forged.repo.exportDocument({ issuer: 'i', subject: 's' }, org, key), /Invalid lifecycle response/);
  const looping = { $transaction: async fn => fn({ $queryRawUnsafe: async (sql, ...values) => sql.includes('execute') ? [{ result: values[0] === 'export'
    ? { format: 'navyix-organization-export/2', requestId: values[3] } : { section: JSON.parse(values[2]).section, items: Array(JSON.parse(values[2]).limit).fill({}), next: JSON.parse(values[2]).after ?? 'same' } }] : [{}] }) };
  await assert.rejects(new PrismaLifecycleRepository(looping).exportDocument({ issuer: 'i', subject: 's' }, org, key), /Invalid lifecycle response/);
});

const remainders = await readFile(new URL('../../../apps/api/prisma/migrations/202611140010_lifecycle_remainders/migration.sql', import.meta.url), 'utf8');
test('remainders migration: additive, forced RLS on the new table, executor cannot complete erasures, same guarded function', () => {
  assert.match(remainders, /CREATE TABLE navyix_lifecycle\.erasure_request/);
  assert.match(remainders, /ALTER TABLE navyix_lifecycle\.erasure_request ENABLE ROW LEVEL SECURITY/);
  assert.match(remainders, /ALTER TABLE navyix_lifecycle\.erasure_request FORCE ROW LEVEL SECURITY/);
  assert.match(remainders, /REVOKE ALL ON navyix_lifecycle\.erasure_request FROM PUBLIC,navyix_runtime/);
  assert.match(remainders, /WITH CHECK \(org_id::text=current_setting\('navyix\.org_id',true\) AND state IN \('requested','cancelled'\)\)/);
  assert.doesNotMatch(remainders, /GRANT UPDATE\([^)]*completed_at/);
  assert.match(remainders, /GRANT UPDATE\(role\) ON public."Membership" TO navyix_lifecycle_executor/);
  assert.match(remainders, /CREATE OR REPLACE FUNCTION navyix_lifecycle\.execute\(command text, organization uuid, payload jsonb, p_request_id uuid\)/);
  assert.match(remainders, /SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET row_security=on/);
  assert.match(remainders, /ALTER FUNCTION navyix_lifecycle\.execute\(text,uuid,jsonb,uuid\) OWNER TO navyix_lifecycle_executor/);
  assert.match(remainders, /REVOKE CREATE ON SCHEMA navyix_lifecycle FROM navyix_lifecycle_executor/);
  assert.doesNotMatch(remainders, /GRANT [^;]*navyix_lifecycle_executor TO/);
  // The only DROP is the audit policy being re-created with the new actions; no data is deleted or truncated.
  assert.deepEqual(remainders.match(/\bDROP\b[^;]*/g), ['DROP POLICY lifecycle_audit_insert ON public."AuditEvent"']);
  assert.doesNotMatch(remainders, /DELETE FROM|\bTRUNCATE\b|GRANT [^;]*\bDELETE\b/i);
  assert.doesNotMatch(remainders, /token_hash'|'tokenHash'/);
});
test('remainders function: owner-only new commands, authorization before replay, export pages need this transaction’s audit row', () => {
  const body = remainders.slice(remainders.indexOf('CREATE OR REPLACE FUNCTION'));
  assert.match(body, /command IN \('export','export\.page','deletion\.request','deletion\.cancel','member\.restore','ownership\.transfer',\s*'erasure\.request','erasure\.cancel'\) AND member\.role<>'OWNER'/);
  assert.ok(body.indexOf("member.role NOT IN ('OWNER','ADMIN')") < body.indexOf('SELECT * INTO receipt'));
  assert.ok(body.indexOf("IF command='export.page'") < body.indexOf('SELECT * INTO receipt'), 'pages are reads, not idempotent writes');
  assert.match(body, /a\.xmin::text::bigint=\(pg_current_xact_id\(\)::text::bigint % 4294967296\)/);
  assert.match(body, /UPDATE public."Membership" SET role='OWNER'[^;]*;\s*UPDATE public."Membership" SET role='ADMIN' WHERE "orgId"=organization AND "userId"=actor\.id/);
  assert.match(body, /UPDATE public."Membership" SET active=true,role='VIEWER'/);
  assert.match(body, /IF target_id=actor\.id THEN RAISE EXCEPTION USING ERRCODE='NXL02'/);
  assert.ok(body.lastIndexOf('INSERT INTO public."AuditEvent"') < body.indexOf('INSERT INTO navyix_lifecycle.request'));
  assert.doesNotMatch(body, /3500000|3000000/, 'the former single-document limits are gone');
  // Exports read a serializable snapshot without the exclusive organization lock; mutations keep FOR UPDATE.
  assert.match(body, /IF command IN \('members','usage','export','export\.page'\) THEN\s*SELECT \* INTO org FROM public."Organization" WHERE id=organization AND active;\s*ELSE\s*SELECT \* INTO org FROM public."Organization" WHERE id=organization AND active FOR UPDATE;/);
  // After a completed erasure the organization only sees the pseudonym, in the member list and in the export.
  const pseudonym = /CASE WHEN EXISTS \(SELECT 1 FROM navyix_lifecycle\.erasure_request ce WHERE ce\.org_id=m."orgId" AND ce\.user_id=m."userId" AND ce\.state='completed'\)\s*THEN 'erased-'\|\|replace\(m."userId"::text,'-',''\)\|\|'@erased\.invalid' ELSE u\.email END/g;
  assert.equal(body.match(pseudonym)?.length, 2);
  assert.equal((body.match(/u\.email/g) || []).length, 2, 'no other read of the member email');
});
