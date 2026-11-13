import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { LifecycleService, lifecycleError, PrismaLifecycleRepository } from '../src/lifecycle.mjs';
const org = '11111111-1111-4111-8111-111111111111', user = '22222222-2222-4222-8222-222222222222', key = '33333333-3333-4333-8333-333333333333';
const principal = { issuer: 'https://issuer.test', subject: 'owner', email: 'spoof@example.com', role: 'OWNER' };
function fixture() {
  const calls = [];
  const repository = { execute: async (...args) => { calls.push(args); return { ok: true }; } };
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
    NXL03: [409, 'SOLE_PROJECT_ADMIN'], NXL04: [413, 'EXPORT_TOO_LARGE'], NXL05: [403, 'ROLE_FORBIDDEN'], NXL06: [409, 'INVALID_TRANSITION'],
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
  await repo({ safe: true, isolated: true, nonowner: true, tables: 3, guarded: true }).assertRuntime();
  for (const bad of [{ safe: false }, { isolated: false }, { nonowner: false }, { tables: 2 }, { guarded: false }])
    await assert.rejects(repo({ safe: true, isolated: true, nonowner: true, tables: 3, guarded: true, ...bad }).assertRuntime());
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
