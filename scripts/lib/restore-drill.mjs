/** Backup/restore drill: two disposable PostgreSQL 17 containers (source, then a SECOND fresh restore target).
 * Loopback only, explicit --run, per-run random credentials held in memory, self-cleaning, redacted report that is
 * never overwritten. No cloud, CI or customer data. Rows are seeded through the real bootstrap script and the real
 * WorkflowService/LifecycleService (no ad-hoc bypass code in the product). See docs/runbooks/backup-restore.md.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runProcess, redact, sanitize, localEndpoint, isolatedEnvironment, databasePort } from './integration-lab.mjs';

export const LABEL = 'io.navyix.restore-drill.run';
export const IMAGE = 'postgres:17-alpine';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const HEX_ID = /^[a-f0-9]{64}$/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const USAGE = 'Usage: node scripts/restore-drill.mjs [--run] [--report PATH] [--image postgres:17-alpine|postgres@sha256:DIGEST]';
const fail = message => { throw new Error(message); };
export const ISSUER = 'https://restore-drill.navyix-lab.invalid/realms/drill';
export const RESTRICTED_ROLES = Object.freeze(['navyix_app', 'navyix_runtime', 'navyix_browser']);

export function options(args) {
  const result = { run: false, report: null, image: IMAGE };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (seen.has(key)) fail(`Repeated option: ${key}`);
    seen.add(key);
    if (key === '--run') result.run = true;
    else if ((key === '--report' || key === '--image') && args[i + 1] && !args[i + 1].startsWith('--')) result[key.slice(2)] = args[++i];
    else fail(USAGE);
  }
  if (!/^postgres:17(?:\.\d+)?-alpine(?:\d+(?:\.\d+)?)?$/.test(result.image) && !/^postgres@sha256:[a-f0-9]{64}$/.test(result.image)) fail('Use an official PostgreSQL 17 Alpine tag or a reviewed postgres@sha256 digest.');
  return result;
}

const REQUIRED = ['apps/api/prisma/schema.prisma', 'apps/api/prisma/roles.sql', 'apps/api/prisma/browser-roles.sql', 'apps/api/prisma/migrations/migration_lock.toml',
  'apps/api/scripts/bootstrap-organization.mjs', 'scripts/lib/restore-drill-child.mjs', 'packages/server/src/index.mjs'];
const DEPENDENCIES = [['apps/api', 'prisma'], ['apps/api', '@prisma/client']];
export function prerequisites(root, { version = process.versions.node, exists = existsSync, dependency } = {}) {
  const checks = [{ name: 'Node.js >= 22', passed: Number(version.split('.')[0]) >= 22 }];
  for (const file of REQUIRED) checks.push({ name: `File: ${file}`, passed: exists(resolve(root, file)) });
  for (const [directory, name] of DEPENDENCIES) {
    let passed = false;
    try {
      if (dependency) passed = Boolean(dependency(directory, name));
      else { const req = createRequire(resolve(root, directory, 'package.json')); try { passed = Boolean(req.resolve(name)); } catch { passed = Boolean(req.resolve(`${name}/package.json`)); } }
    } catch { /* blocked, never skipped */ }
    checks.push({ name: `Installed: ${directory} → ${name}`, passed });
  }
  return checks;
}

const hex = bytes => randomBytes(bytes).toString('hex');
/** Independent credentials for the source and the restore target: a restore must not depend on any source secret. */
export function credentials(runId = randomUUID()) {
  if (!UUID.test(runId)) fail('Invalid drill run identifier.');
  const side = name => ({ name: `navyix-restore-${name}-${runId}`, adminPassword: hex(32), runtimePassword: hex(32), browserPassword: hex(32) });
  return { runId, database: 'navyix_restore_drill', source: side('src'), target: side('dst') };
}
export const secretsOf = c => [c.source, c.target].flatMap(s => [s.adminPassword, s.runtimePassword, s.browserPassword]);
export function urls(side, c, port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('Invalid local database port.');
  const url = (user, password) => `postgresql://${user}:${password}@127.0.0.1:${port}/${c.database}?sslmode=disable`;
  return { admin: url('postgres', side.adminPassword), runtime: url('navyix_app', side.runtimePassword), browser: url('navyix_browser', side.browserPassword) };
}

/** Everything is derived from the catalogs, so tables added by later migrations are covered without editing this file. */
export const INVENTORY_SQL = `SELECT json_build_object(
  'tables', (SELECT coalesce(json_agg(json_build_object('schema', n.nspname, 'name', c.relname, 'rls', c.relrowsecurity, 'force', c.relforcerowsecurity, 'acl', c.relacl::text, 'owner', pg_get_userbyid(c.relowner)) ORDER BY n.nspname, c.relname), '[]'::json)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_toast'),
  'policies', (SELECT coalesce(json_agg(json_build_object('s', schemaname, 't', tablename, 'p', policyname, 'cmd', cmd, 'roles', roles::text, 'q', qual, 'c', with_check) ORDER BY schemaname, tablename, policyname), '[]'::json) FROM pg_policies),
  'functions', (SELECT coalesce(json_agg(json_build_object('s', n.nspname, 'f', p.proname, 'args', pg_get_function_identity_arguments(p.oid), 'secdef', p.prosecdef, 'owner', pg_get_userbyid(p.proowner), 'acl', p.proacl::text, 'defMd5', md5(pg_get_functiondef(p.oid))) ORDER BY n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)), '[]'::json)
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.prokind IN ('f','p')),
  'schemas', (SELECT coalesce(json_agg(json_build_object('name', nspname, 'owner', pg_get_userbyid(nspowner), 'acl', nspacl::text) ORDER BY nspname), '[]'::json) FROM pg_namespace WHERE nspname NOT IN ('pg_catalog','information_schema') AND nspname !~ '^pg_toast' AND nspname !~ '^pg_temp'),
  'roles', (SELECT coalesce(json_agg(json_build_object('role', r.rolname, 'super', r.rolsuper, 'bypassRls', r.rolbypassrls, 'login', r.rolcanlogin, 'createDb', r.rolcreatedb, 'createRole', r.rolcreaterole, 'inherit', r.rolinherit,
    'memberOf', (SELECT coalesce(json_agg(b.rolname ORDER BY b.rolname), '[]'::json) FROM pg_auth_members m JOIN pg_roles b ON b.oid = m.roleid WHERE m.member = r.oid)) ORDER BY r.rolname), '[]'::json) FROM pg_roles r WHERE r.rolname LIKE 'navyix\\_%'),
  'migrations', (SELECT coalesce(json_agg(json_build_object('name', migration_name, 'checksum', checksum, 'applied', finished_at IS NOT NULL, 'rolledBack', rolled_back_at IS NOT NULL) ORDER BY migration_name), '[]'::json) FROM public._prisma_migrations)
)::text`;

/** One statement returning (table, row count, content checksum) for every table. Identifiers come from the catalog and are re-validated. */
export function checksumSql(tables) {
  if (!Array.isArray(tables) || !tables.length) fail('No tables to checksum.');
  const parts = tables.map(({ schema, name }) => {
    if (!IDENT.test(schema) || !IDENT.test(name)) fail(`Unexpected identifier: ${schema}.${name}`);
    const q = `"${schema}"."${name}"`;
    return `SELECT '${schema}.${name}' AS t, count(*)::bigint AS n, md5(coalesce(string_agg(x::text, E'\\n' ORDER BY x::text), '')) AS h FROM ${q} x`;
  });
  return parts.join('\nUNION ALL\n') + '\nORDER BY t;';
}
export function parseChecksums(text) {
  const out = {};
  for (const line of String(text).split('\n').map(l => l.trim()).filter(Boolean)) {
    const [t, n, h] = line.split('|');
    if (!t || !/^\d+$/.test(n ?? '') || !/^[a-f0-9]{32}$/.test(h ?? '')) fail('Unparseable checksum output.');
    out[t] = { rows: Number(n), md5: h };
  }
  return out;
}
/** Also: PostgreSQL re-deparses nested AND chains in CHECK expressions after a restore (same semantics, different parentheses), so CHECK lines are compared without parentheses. */
/** pg_dump embeds a random \restrict token and comments that differ per run; remove only those before hashing the schema. */
export function normalizeSchemaDump(text) {
  return String(text).split('\n').map(l => l.replace(/\s+$/, '')).filter(l => l && !l.startsWith('--') && !/^\\(?:un)?restrict\b/.test(l)).map(l => (l.includes(' CHECK ') ? l.replace(/[() ]+/g, ' ') : l)).join('\n');
}
export const sha256 = text => createHash('sha256').update(text).digest('hex');

const stable = value => JSON.stringify(value);
/** An owner-only table ACL is stored explicitly after REVOKE ... FROM PUBLIC but is omitted (NULL = default) after restore: equivalent. */
const normalizeTable = t => ({ ...t, acl: t.acl === `{${t.owner}=arwdDxtm/${t.owner}}` ? null : t.acl });
/** Returns a list of human-readable differences; empty means equal. */
export function compareSnapshots(source, target) {
  const diffs = [];
  const compare = (label, a, b) => { if (stable(a) !== stable(b)) diffs.push(`${label} differs`); };
  compare('table list, RLS flags, owners and table ACLs', source.inventory.tables.map(normalizeTable), target.inventory.tables.map(normalizeTable));
  compare('RLS policies', source.inventory.policies, target.inventory.policies);
  compare('functions (definitions, owners, SECURITY DEFINER, ACLs)', source.inventory.functions, target.inventory.functions);
  compare('schema owners and ACLs', source.inventory.schemas, target.inventory.schemas);
  compare('restricted roles (attributes and memberships)', source.inventory.roles, target.inventory.roles);
  compare('_prisma_migrations (names, checksums, applied state)', source.inventory.migrations, target.inventory.migrations);
  compare('normalized schema-only dump hash', source.schemaSha256, target.schemaSha256);
  if (source.schemaSha256 !== target.schemaSha256 && source.schemaText && target.schemaText) {
    const a = source.schemaText.split('\n'), b = target.schemaText.split('\n'), sample = [];
    const setA = new Set(a), setB = new Set(b);
    for (const line of a) if (!setB.has(line) && sample.length < 6) sample.push(`only in source: ${line.slice(0, 160)}`);
    for (const line of b) if (!setA.has(line) && sample.length < 12) sample.push(`only in target: ${line.slice(0, 160)}`);
    diffs.push(...sample.map(s => `schema line ${s}`));
  }
  for (const t of source.inventory.tables) {
    const o = target.inventory.tables.find(x => x.schema === t.schema && x.name === t.name);
    if (o && stable(normalizeTable(t)) !== stable(normalizeTable(o))) diffs.push(`table ${t.schema}.${t.name} metadata differs: ${stable({ source: { rls: t.rls, force: t.force, owner: t.owner, acl: t.acl }, target: { rls: o.rls, force: o.force, owner: o.owner, acl: o.acl } }).slice(0, 400)}`);
  }
  const names = new Set([...Object.keys(source.checksums), ...Object.keys(target.checksums)]);
  for (const name of [...names].sort()) {
    const a = source.checksums[name], b = target.checksums[name];
    if (!a || !b) diffs.push(`table ${name} exists on only one side`);
    else {
      if (a.rows !== b.rows) diffs.push(`row count differs for ${name}: ${a.rows} vs ${b.rows}`);
      if (a.md5 !== b.md5) diffs.push(`content checksum differs for ${name}`);
    }
  }
  return diffs;
}
/** Forced RLS must still be on every table that had it; restricted roles must keep their safe attributes. */
export function securityFindings(source, target) {
  const findings = [];
  const protectedBefore = source.inventory.tables.filter(t => t.rls || t.force);
  if (!protectedBefore.length) findings.push('source had no table with row security (drill is not meaningful)');
  for (const t of protectedBefore) {
    const after = target.inventory.tables.find(x => x.schema === t.schema && x.name === t.name);
    if (!after) findings.push(`table ${t.schema}.${t.name} missing after restore`);
    else if (t.rls && !after.rls) findings.push(`RLS disabled after restore on ${t.schema}.${t.name}`);
    else if (t.force && !after.force) findings.push(`FORCE RLS disabled after restore on ${t.schema}.${t.name}`);
  }
  for (const role of ['navyix_app', 'navyix_browser']) {
    const r = target.inventory.roles.find(x => x.role === role);
    if (!r) findings.push(`role ${role} missing on the restore target`);
    else if (r.super || r.bypassRls || r.createDb || r.createRole) findings.push(`role ${role} has elevated attributes on the restore target`);
  }
  const app = target.inventory.roles.find(x => x.role === 'navyix_app');
  if (app && !app.memberOf.includes('navyix_runtime')) findings.push('navyix_app is not a member of navyix_runtime on the restore target');
  const executors = target.inventory.functions.filter(f => f.s.startsWith('navyix_') && f.f === 'execute');
  if (executors.length < 3) findings.push(`expected SECURITY DEFINER executor functions (ai, invitations, lifecycle); found ${executors.length}`);
  for (const f of target.inventory.functions) if (f.s.startsWith('navyix_') && f.secdef && /(?:^{|,)=X\//.test(f.acl ?? '')) findings.push(`PUBLIC may execute ${f.s}.${f.f}`);
  return findings;
}
/** Cluster roles are not part of a per-database dump. Keep only Navyix role statements from `pg_dumpall --roles-only --no-role-passwords`
 * (never the postgres superuser or other tenants' roles) so a fresh cluster can accept the restore. */
export function navyixRoleStatements(text) {
  const out = [];
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('--') || line.startsWith('\\')) continue;
    if (/\bpassword\b/i.test(line)) fail('Role dump contains a password; refusing to apply it.');
    if (/^(CREATE ROLE|ALTER ROLE|GRANT|REVOKE)\b/i.test(line) && /\bnavyix_[a-z_]+/.test(line) && !/\bpostgres\b/i.test(line.replace(/GRANTED BY postgres/i, ''))) out.push(line);
  }
  return out;
}
export function formatBytes(n) { return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1048576).toFixed(2)} MiB`; }
export const dumpArgs = file => ['pg_dump', '-U', 'postgres', '-d', 'DBNAME', '--format=custom', '--compress=6', '--no-password', '--file', file];
export const restoreArgs = file => ['pg_restore', '-U', 'postgres', '-d', 'DBNAME', '--exit-on-error', '--no-password', file];
export function membershipSql(orgId, subject, email, role = 'CONTRIBUTOR') {
  if (!UUID.test(orgId) || !['CONTRIBUTOR', 'REVIEWER', 'VIEWER'].includes(role)) fail('Invalid membership input.');
  const q = v => `'${String(v).replace(/'/g, "''")}'`, userId = randomUUID();
  return `BEGIN;\nINSERT INTO "User"(id,"oidcIssuer","oidcSubject",email) VALUES (${q(userId)},${q(ISSUER)},${q(subject)},${q(email)});\n` +
    `INSERT INTO "Membership"(id,"orgId","userId",role) VALUES (${q(randomUUID())},${q(orgId)},${q(userId)},${q(role)});\n` +
    `INSERT INTO "AuditEvent"(id,"orgId","actorId",action,"entityType","entityId",metadata) VALUES (${q(randomUUID())},${q(orgId)},${q(userId)},'organization.member.provisioned','Membership',${q(userId)},'{"administrativeOperation":true,"drill":true}');\nCOMMIT;\n`;
}

export async function execute(root, settings, dependencies = {}) {
  const { run = runProcess, signal, env = process.env, progress = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)), makeCredentials = credentials, now = () => performance.now() } = dependencies;
  const checks = dependencies.checks ?? prerequisites(root);
  const report = { schemaVersion: 1, scope: 'backup-restore-drill: disposable PostgreSQL 17 source and a second fresh restore target', startedAt: new Date().toISOString(),
    status: 'blocked', checks, steps: [], timings: {}, cleanup: { status: 'not-created' },
    notProven: ['Restore of a real production database, its size, WAL/PITR, managed-service backups or cross-region copies', 'Recovery time/point objectives (a laptop drill with a few hundred rows proves procedure and integrity, not RTO/RPO)',
      'Encrypted backup storage, retention and access control of backup artifacts', 'Application-level behaviour after restore in a deployed environment (only assertRuntime and a tenant read were run)',
      'Cluster-level state other than the Navyix roles (extensions, tablespaces, other databases, postgresql.conf, pg_hba.conf)'] };
  let c, safeEnv, secrets = [], completed = false, workDir;
  const containers = [];
  const finish = () => { report.finishedAt = new Date().toISOString(); return sanitize(report, secrets); };
  const step = async (name, command, args, configuration = {}, { optional = false, cleanup = false } = {}) => {
    if (!cleanup && signal?.aborted) fail('Interrupted.');
    progress(name);
    let result;
    try { result = await run(command, args, { cwd: root, env: safeEnv, timeout: 120_000, signal: cleanup ? undefined : signal, ...configuration }); }
    catch (error) { result = { status: null, error: error.message, stdout: '', stderr: '' }; }
    const passed = result.status === 0 && !result.error;
    report.steps.push({ name, status: passed ? 'passed' : optional ? 'pending' : 'failed', exitCode: result.status ?? null,
      ...(passed ? {} : { diagnostic: redact(result.error || result.stderr || result.stdout || 'Command failed', secrets).slice(-3000) }) });
    if (!passed && !optional) fail(`${name} failed.`);
    return result;
  };
  const timed = async (label, fn) => { const t = now(); try { return await fn(); } finally { report.timings[label] = Math.round(now() - t); } };
  try {
    if (checks.some(check => !check.passed)) return finish();
    if (env.DOCKER_HOST && !localEndpoint(env.DOCKER_HOST)) { checks.push({ name: 'Local Docker endpoint (remote DOCKER_HOST refused)', passed: false }); return finish(); }
    if (env.DOCKER_HOST) { checks.push({ name: 'Use a named local Docker context instead of DOCKER_HOST override', passed: false }); return finish(); }
    if (env.DOCKER_TLS_VERIFY || env.DOCKER_CERT_PATH) { checks.push({ name: 'No remote Docker TLS overrides', passed: false }); return finish(); }
    safeEnv = isolatedEnvironment(env);
    const context = JSON.parse((await step('Inspect local Docker context', 'docker', ['context', 'inspect'])).stdout);
    if (!Array.isArray(context) || context.length !== 1 || !localEndpoint(context[0]?.Endpoints?.docker?.Host)) fail('Docker context is not a local Unix socket or Windows named pipe.');
    const engine = (await step('Docker daemon available', 'docker', ['info', '--format', '{{.ServerVersion}}'])).stdout.trim();
    if (!/^\d+\.\d+\.\d+/.test(engine) || Number(engine.split('.')[0]) < 28) fail('Docker Engine 28+ is required for the loopback publishing security fix.');
    report.dockerEngine = engine;
    const image = JSON.parse((await step('Reviewed PostgreSQL image available locally (never pulled)', 'docker', ['image', 'inspect', settings.image])).stdout);
    if (!Array.isArray(image) || image.length !== 1 || !/^sha256:[a-f0-9]{64}$/.test(image[0]?.Id)) fail('Could not identify a local PostgreSQL image.');
    report.image = { requested: settings.image, id: image[0].Id, repoDigests: image[0].RepoDigests || [] };
    if (!settings.run) { report.status = 'prerequisites-passed'; return finish(); }

    c = makeCredentials(); secrets = secretsOf(c); report.runId = c.runId;
    workDir = resolve(root, '.navyix', 'restore-drill', c.runId);
    mkdirSync(workDir, { recursive: true });
    const prismaManifest = createRequire(resolve(root, 'apps/api/package.json')).resolve('prisma/package.json');
    const prismaBin = resolve(prismaManifest, '..', JSON.parse(readFileSync(prismaManifest, 'utf8')).bin.prisma);
    const schemaPath = resolve(root, 'apps/api/prisma/schema.prisma');

    // Both containers are created the same hardened way as the labs: loopback publish, resource limits, tmpfs data, never pulled.
    const start = async (side, label) => {
      const created = await step(`Create ${label} PostgreSQL container`, 'docker', ['create', '--pull', 'never', '--name', side.name, '--label', `${LABEL}=${c.runId}`,
        '--publish', '127.0.0.1::5432', '--memory', '768m', '--cpus', '1', '--pids-limit', '256', '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=268435456',
        '--env', 'POSTGRES_DB', '--env', 'POSTGRES_USER', '--env', 'POSTGRES_PASSWORD', image[0].Id],
        { env: { ...safeEnv, POSTGRES_DB: c.database, POSTGRES_USER: 'postgres', POSTGRES_PASSWORD: side.adminPassword } });
      const id = created.stdout.trim();
      if (!HEX_ID.test(id)) fail('Invalid container ID; no unverified container will be removed.');
      containers.push(id); report.cleanup = { status: 'required' };
      await step(`Start ${label} PostgreSQL`, 'docker', ['start', id]);
      const port = databasePort((await step(`Verify ${label} loopback-only binding`, 'docker', ['port', id, '5432/tcp'])).stdout);
      let ready = false;
      for (let attempt = 0; attempt < 60 && !ready; attempt++) {
        const health = await step(`${label} readiness ${attempt + 1}`, 'docker', ['exec', id, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', c.database], { timeout: 5000 }, { optional: true });
        ready = health.status === 0 && !health.error;
        if (!ready) await sleep(500);
      }
      if (!ready) fail(`${label} PostgreSQL did not become ready.`);
      return { id, port };
    };
    const psql = (id, name, sql, extra = []) => step(name, 'docker', ['exec', '-i', id, 'psql', '-X', '--set', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', c.database, ...extra], { input: sql });
    const provisionRoles = async (id, side, label) => {
      await psql(id, `Create restricted roles on the ${label}`, readFileSync(resolve(root, 'apps/api/prisma/roles.sql'), 'utf8') + '\n' + readFileSync(resolve(root, 'apps/api/prisma/browser-roles.sql'), 'utf8'));
      await psql(id, `Assign per-run credentials on the ${label}`, `ALTER ROLE navyix_app PASSWORD '${side.runtimePassword}';\nALTER ROLE navyix_browser PASSWORD '${side.browserPassword}';\n`);
    };
    const child = (mode, input, env) => step(`Drill helper: ${mode}`, process.execPath, [resolve(root, 'scripts/lib/restore-drill-child.mjs'), mode], { input: JSON.stringify(input), env: { ...safeEnv, ...env }, timeout: 180_000 });
    const snapshot = async (id, label) => {
      const query = (name, sql) => step(`${label}: ${name}`, 'docker', ['exec', '-i', id, 'psql', '-X', '-A', '-t', '-q', '--set', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', c.database], { input: sql });
      const inventory = JSON.parse((await query('catalog inventory', INVENTORY_SQL)).stdout.trim());
      const checksums = parseChecksums((await query('row counts and content checksums', checksumSql(inventory.tables))).stdout);
      const dump = await step(`${label}: schema-only dump for comparison`, 'docker', ['exec', id, 'pg_dump', '-U', 'postgres', '-d', c.database, '--schema-only', '--no-password']);
      const schemaText = normalizeSchemaDump(dump.stdout);
      return { inventory, checksums, schemaSha256: sha256(schemaText), schemaText };
    };

    // 1. Source: roles, ALL migrations, seed two organizations through real product/administrative paths.
    const src = await timed('sourceSetupMs', async () => {
      const s = await start(c.source, 'source');
      await provisionRoles(s.id, c.source, 'source');
      const u = urls(c.source, c, s.port);
      await step('Apply every migration to the source (prisma migrate deploy)', process.execPath, [prismaBin, 'migrate', 'deploy', '--schema', schemaPath], { env: { ...safeEnv, DATABASE_URL: u.runtime, MIGRATION_DATABASE_URL: u.admin }, timeout: 180_000 });
      return { ...s, urls: u };
    });
    const bootstrap = async (name, slug, subject, email) => {
      const input = join(workDir, `bootstrap-${slug}.json`);
      try {
        writeFileSync(input, JSON.stringify({ name, slug, issuer: ISSUER, subject, email }), { mode: 0o600 });
        const out = await step(`Bootstrap ${name} through apps/api/scripts/bootstrap-organization.mjs`, process.execPath, ['scripts/bootstrap-organization.mjs', input],
          { cwd: resolve(root, 'apps/api'), env: { ...safeEnv, DATABASE_URL: src.urls.runtime, MIGRATION_DATABASE_URL: src.urls.admin, CONFIRM_ORG_BOOTSTRAP: 'yes' }, timeout: 60_000 });
        const id = JSON.parse(out.stdout.trim().split('\n').pop()).organizationId;
        if (!UUID.test(id)) fail('Bootstrap did not return an organization ID.');
        return id;
      } finally { rmSync(input, { force: true }); }
    };
    const short = c.runId.slice(0, 8);
    const subjects = { ownerA: randomUUID(), ownerB: randomUUID(), memberA: randomUUID() };
    const orgA = await bootstrap('Drill Org A', `drill-org-a-${short}`, subjects.ownerA, `owner.a.${short}@navyix-lab.invalid`);
    const orgB = await bootstrap('Drill Org B', `drill-org-b-${short}`, subjects.ownerB, `owner.b.${short}@navyix-lab.invalid`);
    await psql(src.id, 'Provision one additional org A member (administrative SQL, the documented path)', membershipSql(orgA, subjects.memberA, `member.a.${short}@navyix-lab.invalid`));
    const seeded = JSON.parse((await child('seed', { root, runtimeUrl: src.urls.runtime, issuer: ISSUER, orgs: [{ key: 'A', id: orgA, subject: subjects.ownerA }, { key: 'B', id: orgB, subject: subjects.ownerB }] }, {})).stdout.trim().split('\n').pop());
    report.seed = { commandsApplied: seeded.commands, organizations: Object.fromEntries(Object.entries(seeded.organizations).map(([k, v]) => [k, { id: v.id, projects: v.projects.length, exportBytes: v.exportBytes }])), via: 'bootstrap-organization.mjs, WorkflowService, LifecycleService (runtime role, RLS in force), one administrative-SQL member' };

    // 2. Source snapshot, then dump (custom format).
    const before = await timed('sourceSnapshotMs', () => snapshot(src.id, 'source'));
    report.source = { tables: before.inventory.tables.length, rowsTotal: Object.values(before.checksums).reduce((s, x) => s + x.rows, 0), tablesWithRows: Object.entries(before.checksums).filter(([, x]) => x.rows > 0).map(([t]) => t),
      emptyTables: Object.entries(before.checksums).filter(([, x]) => x.rows === 0).map(([t]) => t), migrations: before.inventory.migrations.length, schemaSha256: before.schemaSha256 };
    const dumpInContainer = '/tmp/navyix-drill.dump', dumpOnHost = join(workDir, 'navyix-drill.dump');
    const dumpCommand = dumpArgs(dumpInContainer).map(a => a === 'DBNAME' ? c.database : a);
    await timed('dumpMs', () => step('pg_dump --format=custom of the source database', 'docker', ['exec', src.id, ...dumpCommand], { timeout: 300_000 }));
    await timed('copyOutMs', () => step('Copy the dump out of the source container', 'docker', ['cp', `${src.id}:${dumpInContainer}`, dumpOnHost]));
    report.dump = { format: 'custom (pg_dump --format=custom --compress=6)', bytes: statSync(dumpOnHost).size, human: formatBytes(statSync(dumpOnHost).size), sha256: sha256(readFileSync(dumpOnHost)) };

    // 3. SECOND fresh container: roles first (they are cluster objects, not in the dump), then pg_restore.
    const dst = await timed('targetSetupMs', async () => {
      const s = await start(c.target, 'restore target');
      // Roles first: they are cluster objects. The source's role definitions (without password hashes) are recreated, then fresh passwords are set.
      const roleDump = await step('pg_dumpall --roles-only --no-role-passwords on the source', 'docker', ['exec', src.id, 'pg_dumpall', '-U', 'postgres', '--roles-only', '--no-role-passwords', '--no-password']);
      const statements = navyixRoleStatements(roleDump.stdout);
      report.roles = { statementsApplied: statements.length, roleNames: [...new Set(statements.flatMap(l => l.match(/\bnavyix_[a-z_]+/g) ?? []))].sort() };
      await psql(s.id, 'Recreate Navyix roles on the restore target (no passwords carried over)', statements.join('\n') + '\n');
      await psql(s.id, 'Assign fresh per-run credentials on the restore target', `ALTER ROLE navyix_app PASSWORD '${c.target.runtimePassword}';\nALTER ROLE navyix_browser PASSWORD '${c.target.browserPassword}';\n`);
      return { ...s, urls: urls(c.target, c, s.port) };
    });
    await timed('copyInMs', () => step('Copy the dump into the restore target', 'docker', ['cp', dumpOnHost, `${dst.id}:${dumpInContainer}`]));
    const restoreCommand = restoreArgs(dumpInContainer).map(a => a === 'DBNAME' ? c.database : a);
    await timed('restoreMs', () => step('pg_restore into the fresh target (--exit-on-error)', 'docker', ['exec', dst.id, ...restoreCommand], { timeout: 300_000 }));

    // 4. Verification.
    const after = await timed('targetSnapshotMs', () => snapshot(dst.id, 'restore target'));
    let verification;
    await timed('verifyMs', async () => {
      const diffs = compareSnapshots(before, after), findings = securityFindings(before, after);
      const runtime = JSON.parse((await child('verify', { root, runtimeUrl: dst.urls.runtime, issuer: ISSUER, seeded }, {})).stdout.trim().split('\n').pop());
      verification = { schemaAndMigrationTablesEqual: !diffs.some(d => /schema|_prisma_migrations|table list/.test(d)), rowCountsEqual: !diffs.some(d => d.startsWith('row count')),
        contentChecksumsEqual: !diffs.some(d => d.startsWith('content checksum') || d.includes('exists on only one side')), differences: diffs,
        forcedRlsAndRoles: { findings, protectedTables: after.inventory.tables.filter(t => t.rls && t.force).map(t => `${t.schema}.${t.name}`) },
        restoredRuntime: runtime, tablesCompared: Object.keys(after.checksums).length, rowsCompared: Object.values(after.checksums).reduce((s, x) => s + x.rows, 0) };
      report.verification = verification;
      if (diffs.length || findings.length || runtime.checks.some(x => !x.passed)) fail('Restore verification found differences or failed checks.');
    });
    // Negative control: the comparison must notice a one-character content change on the target.
    await psql(dst.id, 'Negative control: change one restored row', `UPDATE "Organization" SET name = name || 'x' WHERE id = '${orgA}';`);
    const tampered = await snapshot(dst.id, 'restore target (negative control)');
    const detected = compareSnapshots(before, tampered).some(d => d.includes('content checksum differs for public.Organization'));
    report.negativeControl = { description: 'one organization name changed on the target after verification', detected };
    if (!detected) fail('Negative control: the content checksum did not detect a changed row.');
    completed = true; report.status = 'requested-checks-passed';
  } catch (error) {
    report.status = signal?.aborted ? 'interrupted' : report.runId ? 'failed' : 'blocked';
    report.error = redact(error.message, secrets);
  } finally {
    let cleanupOk = true;
    for (const id of containers) {
      try {
        const inspection = await step('Verify ownership before cleanup', 'docker', ['inspect', id], { timeout: 20_000 }, { cleanup: true });
        const container = JSON.parse(inspection.stdout);
        if (!Array.isArray(container) || container.length !== 1 || container[0]?.Id !== id || container[0]?.Config?.Labels?.[LABEL] !== c.runId) fail('Container ownership label mismatch. Automatic removal refused.');
        await step('Remove only this run’s disposable container and anonymous volumes', 'docker', ['rm', '--force', '--volumes', id], { timeout: 60_000 }, { cleanup: true });
      } catch (error) { cleanupOk = false; report.cleanup = { status: 'failed', containerId: id, error: redact(error.message, secrets) }; }
    }
    if (c) {
      try {
        const left = await step('Confirm no labelled containers remain', 'docker', ['container', 'ls', '--all', '--no-trunc', '--filter', `label=${LABEL}=${c.runId}`, '--format', '{{.ID}}'], { timeout: 20_000 }, { cleanup: true });
        if (left.stdout.trim()) { cleanupOk = false; report.cleanup = { status: 'failed', error: 'Labelled containers remain; remove them manually after review.' }; }
      } catch { cleanupOk = false; }
    }
    if (workDir) { try { rmSync(workDir, { recursive: true, force: true }); } catch { cleanupOk = false; } }
    if (containers.length && cleanupOk) report.cleanup = { status: 'removed', containers };
    if (completed && report.cleanup.status !== 'removed') report.status = 'failed';
    else if (report.cleanup.status === 'failed') report.status = 'failed';
  }
  return finish();
}
