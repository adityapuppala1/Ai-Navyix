import test from 'node:test';
import assert from 'node:assert/strict';
import { options, prerequisites, credentials, secretsOf, urls, checksumSql, parseChecksums, normalizeSchemaDump, sha256, compareSnapshots,
  securityFindings, navyixRoleStatements, membershipSql, formatBytes, dumpArgs, restoreArgs, INVENTORY_SQL, execute } from '../lib/restore-drill.mjs';

const RUN = '11111111-2222-4333-8444-555555555555';

test('options: preflight by default, explicit --run, official PostgreSQL 17 images only, no repeats', () => {
  assert.deepEqual(options([]), { run: false, report: null, image: 'postgres:17-alpine' });
  assert.equal(options(['--run', '--report', 'out.json']).run, true);
  assert.ok(options(['--image', 'postgres@sha256:' + 'a'.repeat(64)]).image.includes('@sha256:'));
  for (const bad of [['--image', 'postgres:16-alpine'], ['--image', 'evil/postgres:17-alpine'], ['--image', 'postgres:latest'], ['--run', '--run'], ['--report'], ['--unknown']]) assert.throws(() => options(bad), bad.join(' '));
});

test('prerequisites block when files or dependencies are missing', () => {
  const checks = prerequisites('/repo', { version: '20.0.0', exists: () => false, dependency: () => false });
  assert.ok(checks.every(c => !c.passed));
  assert.ok(prerequisites('/repo', { version: '24.0.0', exists: () => true, dependency: () => true }).every(c => c.passed));
});

test('credentials: random, independent for source and restore target, all redactable, ports validated', () => {
  const a = credentials(RUN), b = credentials(RUN);
  assert.notEqual(a.source.adminPassword, b.source.adminPassword);
  assert.notEqual(a.source.adminPassword, a.target.adminPassword);
  assert.equal(new Set(secretsOf(a)).size, 6);
  assert.ok(a.source.name.includes(RUN) && a.target.name.includes(RUN) && a.source.name !== a.target.name);
  assert.throws(() => credentials('not-a-uuid'));
  assert.match(urls(a.source, a, 5432).runtime, /^postgresql:\/\/navyix_app:[a-f0-9]{64}@127\.0\.0\.1:5432\//);
  assert.throws(() => urls(a.source, a, 0));
  assert.throws(() => urls(a.source, a, 70000));
});

test('checksumSql covers every table, quotes identifiers and rejects anything that is not a plain identifier', () => {
  const sql = checksumSql([{ schema: 'public', name: 'User' }, { schema: 'navyix_ai', name: 'run' }]);
  assert.match(sql, /FROM "public"\."User" x/);
  assert.match(sql, /FROM "navyix_ai"\."run" x/);
  assert.equal((sql.match(/UNION ALL/g) ?? []).length, 1);
  assert.match(sql, /ORDER BY x::text/);
  assert.throws(() => checksumSql([]));
  for (const bad of [{ schema: 'public', name: 'a"; DROP TABLE x;--' }, { schema: 'p b', name: 'x' }, { schema: 'public', name: '1x' }]) assert.throws(() => checksumSql([bad]));
});

test('parseChecksums reads psql output and rejects malformed rows', () => {
  const out = parseChecksums(`public.User|3|${'a'.repeat(32)}\npublic.Project|0|${'b'.repeat(32)}\n`);
  assert.deepEqual(out['public.User'], { rows: 3, md5: 'a'.repeat(32) });
  assert.equal(out['public.Project'].rows, 0);
  assert.throws(() => parseChecksums('public.User|x|zz'));
  assert.throws(() => parseChecksums('public.User|3'));
});

test('normalizeSchemaDump removes only per-run noise and parenthesisation of CHECK lines', () => {
  const a = normalizeSchemaDump('--\n-- comment\n\\restrict AbCd123\nCREATE TABLE t (\n    id integer,  \n    CONSTRAINT c CHECK ((((a >= 1) AND (a <= 2)) AND (b > 0)))\n);\n\\unrestrict AbCd123\n');
  const b = normalizeSchemaDump('\\restrict XyZ999\nCREATE TABLE t (\n    id integer,\n    CONSTRAINT c CHECK (((a >= 1) AND (a <= 2) AND (b > 0)))\n);\n\\unrestrict XyZ999\n');
  assert.equal(sha256(a), sha256(b));
  assert.ok(!a.includes('restrict') && !a.includes('comment'));
  // Real differences must still change the hash.
  assert.notEqual(sha256(a), sha256(normalizeSchemaDump('CREATE TABLE t (\n    id bigint,\n    CONSTRAINT c CHECK ((a >= 1))\n);')));
  assert.notEqual(sha256(normalizeSchemaDump('ALTER TABLE t ENABLE ROW LEVEL SECURITY;')), sha256(normalizeSchemaDump('')));
});

const table = (name, over = {}) => ({ schema: 'public', name, rls: true, force: true, owner: 'postgres', acl: '{postgres=arwdDxtm/postgres}', ...over });
const roles = () => [{ role: 'navyix_app', super: false, bypassRls: false, login: true, createDb: false, createRole: false, inherit: true, memberOf: ['navyix_runtime'] },
  { role: 'navyix_browser', super: false, bypassRls: false, login: true, createDb: false, createRole: false, inherit: false, memberOf: [] }];
const fn = (s, f, over = {}) => ({ s, f, args: 'x text', secdef: true, owner: `${s}_owner`, acl: '{o=X/o,navyix_runtime=X/o}', defMd5: 'd', ...over });
const snapshot = () => ({
  inventory: { tables: [table('User'), table('Project')], policies: [{ s: 'public', t: 'User', p: 'p' }], functions: [fn('navyix_ai', 'execute'), fn('navyix_invitations', 'execute'), fn('navyix_lifecycle', 'execute')],
    schemas: [{ name: 'public', owner: 'postgres', acl: null }], roles: roles(), migrations: [{ name: 'm1', checksum: 'c', applied: true, rolledBack: false }] },
  checksums: { 'public.User': { rows: 2, md5: 'a'.repeat(32) }, 'public.Project': { rows: 1, md5: 'b'.repeat(32) } }, schemaSha256: 'h', schemaText: 'x'
});

test('compareSnapshots: identical snapshots, and an explicit-owner ACL versus the omitted default are equal', () => {
  assert.deepEqual(compareSnapshots(snapshot(), snapshot()), []);
  const restored = snapshot(); restored.inventory.tables = restored.inventory.tables.map(t => ({ ...t, acl: null }));
  assert.deepEqual(compareSnapshots(snapshot(), restored), []);
});

test('compareSnapshots detects row count, content, schema, migration, policy, function and role differences', () => {
  const mutate = fnc => { const s = snapshot(); fnc(s); return compareSnapshots(snapshot(), s).join(' | '); };
  assert.match(mutate(s => { s.checksums['public.User'].rows = 3; }), /row count differs for public.User: 2 vs 3/);
  assert.match(mutate(s => { s.checksums['public.User'].md5 = 'c'.repeat(32); }), /content checksum differs for public.User/);
  assert.match(mutate(s => { delete s.checksums['public.Project']; }), /exists on only one side/);
  assert.match(mutate(s => { s.inventory.migrations[0].checksum = 'z'; }), /_prisma_migrations/);
  assert.match(mutate(s => { s.inventory.policies = []; }), /RLS policies/);
  assert.match(mutate(s => { s.inventory.functions[0].defMd5 = 'other'; }), /functions/);
  assert.match(mutate(s => { s.inventory.roles[0].bypassRls = true; }), /restricted roles/);
  assert.match(mutate(s => { s.inventory.tables[0].force = false; }), /table public.User metadata differs/);
  const schema = mutate(s => { s.schemaSha256 = 'g'; s.schemaText = 'y'; });
  assert.match(schema, /schema-only dump hash/);
});

test('securityFindings: forced RLS, restricted roles, executor functions and PUBLIC execute are all checked', () => {
  assert.deepEqual(securityFindings(snapshot(), snapshot()), []);
  const bad = fnc => { const s = snapshot(); fnc(s); return securityFindings(snapshot(), s).join(' | '); };
  assert.match(bad(s => { s.inventory.tables[0].rls = false; }), /RLS disabled after restore on public.User/);
  assert.match(bad(s => { s.inventory.tables[0].force = false; }), /FORCE RLS disabled after restore on public.User/);
  assert.match(bad(s => { s.inventory.tables.pop(); }), /missing after restore/);
  assert.match(bad(s => { s.inventory.roles[0].bypassRls = true; }), /elevated attributes/);
  assert.match(bad(s => { s.inventory.roles[0].memberOf = []; }), /not a member of navyix_runtime/);
  assert.match(bad(s => { s.inventory.roles.pop(); }), /navyix_browser missing/);
  assert.match(bad(s => { s.inventory.functions.pop(); }), /executor functions/);
  assert.match(bad(s => { s.inventory.functions[0].acl = '{=X/o,o=X/o}'; }), /PUBLIC may execute navyix_ai.execute/);
  const unprotected = snapshot(); unprotected.inventory.tables = unprotected.inventory.tables.map(t => ({ ...t, rls: false, force: false }));
  assert.match(securityFindings(unprotected, unprotected).join(' '), /no table with row security/);
});

test('navyixRoleStatements keeps only Navyix role statements and refuses password material', () => {
  const dump = ['-- comment', '\\connect x', 'CREATE ROLE navyix_app;', 'ALTER ROLE navyix_app WITH NOSUPERUSER INHERIT LOGIN NOBYPASSRLS;', 'CREATE ROLE postgres;', 'ALTER ROLE postgres WITH SUPERUSER;',
    'CREATE ROLE other_tenant;', 'GRANT navyix_runtime TO navyix_app GRANTED BY postgres;', 'CREATE ROLE navyix_team_executor;'].join('\n');
  assert.deepEqual(navyixRoleStatements(dump), ['CREATE ROLE navyix_app;', 'ALTER ROLE navyix_app WITH NOSUPERUSER INHERIT LOGIN NOBYPASSRLS;', 'GRANT navyix_runtime TO navyix_app GRANTED BY postgres;', 'CREATE ROLE navyix_team_executor;']);
  assert.throws(() => navyixRoleStatements("ALTER ROLE navyix_app WITH PASSWORD 'md5abc';"), /password/);
});

test('membershipSql validates the organization and role and escapes values', () => {
  const sql = membershipSql('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', "o'brien", 'a@b.invalid');
  assert.match(sql, /'o''brien'/);
  assert.match(sql, /^BEGIN;[\s\S]*COMMIT;\n$/);
  assert.throws(() => membershipSql('x', 's', 'e'));
  assert.throws(() => membershipSql('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 's', 'e', 'OWNER'));
});

test('command shapes and formatting', () => {
  assert.deepEqual(dumpArgs('/tmp/x.dump').slice(0, 1), ['pg_dump']);
  assert.ok(dumpArgs('/tmp/x.dump').includes('--format=custom'));
  assert.ok(restoreArgs('/tmp/x.dump').includes('--exit-on-error'));
  assert.equal(formatBytes(512), '512 B'); assert.equal(formatBytes(2048), '2.0 KiB'); assert.equal(formatBytes(3 * 1048576), '3.00 MiB');
  assert.match(INVENTORY_SQL, /pg_policies/); assert.match(INVENTORY_SQL, /_prisma_migrations/); assert.match(INVENTORY_SQL, /relforcerowsecurity/);
});

test('execute: a failed prerequisite or remote Docker endpoint never reaches Docker', async () => {
  const calls = [];
  const run = async (...args) => { calls.push(args); return { status: 0, stdout: '', stderr: '' }; };
  const blocked = await execute('/repo', { run: true, image: 'postgres:17-alpine' }, { checks: [{ name: 'x', passed: false }], run });
  assert.equal(blocked.status, 'blocked'); assert.equal(calls.length, 0);
  const remote = await execute('/repo', { run: true, image: 'postgres:17-alpine' }, { checks: [{ name: 'x', passed: true }], run, env: { DOCKER_HOST: 'tcp://10.0.0.5:2375' } });
  assert.equal(remote.status, 'blocked'); assert.equal(calls.length, 0);
  assert.ok(remote.notProven.some(item => /Recovery time/.test(item)));
});
