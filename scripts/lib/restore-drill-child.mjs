/** Helper for scripts/restore-drill.mjs. Reads one JSON object on stdin, prints one JSON line. Never run by the product or CI.
 * seed:   creates representative rows through the real WorkflowService / LifecycleService (runtime role, RLS in force).
 * verify: against the RESTORED database as the restricted runtime role: assertRuntime of every repository, RLS still
 *         effective, tenant isolation, and an ordinary write. Not a bypass: it uses the same classes the API uses.
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const mode = process.argv[2];
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const require = createRequire(resolve(input.root, 'apps/api/package.json'));
const { PrismaClient } = require('@prisma/client');
const server = await import(pathToFileURL(resolve(input.root, 'packages/server/src/index.mjs')).href);
const db = new PrismaClient({ datasourceUrl: input.runtimeUrl });
const out = line => process.stdout.write(JSON.stringify(line) + '\n');
let clock = Date.now() - 600_000;
const service = new server.WorkflowService(new server.PrismaWorkflowRepository(db), { clock: () => ++clock });

try {
  if (mode === 'seed') {
    const seeded = { organizations: {}, commands: 0 };
    for (const org of input.orgs) {
      const owner = { issuer: input.issuer, subject: org.subject };
      const base = { goal: 'Representative drill data for a restore check', owner: 'Drill owner', environment: 'staging' };
      const projects = [];
      for (const name of [`${org.key} Portal (drill)`, `${org.key} Billing (drill)`]) projects.push((await service.create(owner, org.id, { ...base, name }, randomUUID())).projectId);
      const apply = async (projectId, type, body) => {
        const p = await service.get(owner, org.id, projectId);
        seeded.commands++;
        return service.command(owner, org.id, projectId, { expectedRevision: p.revision, type, input: body }, randomUUID());
      };
      const [p1, p2] = projects;
      await apply(p1, 'requirement.add', { title: 'Email OTP login', acceptance: 'Used codes cannot be reused.' });
      await apply(p1, 'requirement.add', { title: 'Session expiry', acceptance: 'Idle sessions end after 30 minutes.' });
      await apply(p1, 'requirement.review', { id: 'REQ-001', expectedRevision: 1 });
      await apply(p1, 'design.add', { title: 'OTP reuse prevention', decision: 'Atomically consume an unexpired code.', requirementIds: ['REQ-001'] });
      await apply(p1, 'design.review', { id: 'DSN-001' });
      await apply(p1, 'build.add', { label: 'Drill artifact', commitSha: 'a'.repeat(40), artifactDigest: `sha256:${'b'.repeat(64)}`, status: 'succeeded' });
      await apply(p1, 'test.add', { title: 'Reject OTP replay', requirementId: 'REQ-001', steps: 'Submit the same code twice.', expected: 'Second submission rejected.' });
      const report = await service.template(owner, org.id, p1, 'BLD-001');
      report.runId = randomUUID(); report.executedAt = new Date(++clock).toISOString(); report.results[0].status = 'passed';
      await apply(p1, 'results.import', { report });
      await apply(p1, 'assessment.create', { stage: 'release', buildId: 'BLD-001', environment: 'staging' });
      await apply(p2, 'requirement.add', { title: 'Invoice export', acceptance: 'Exports contain only the caller organization.' });
      const lifecycle = new server.LifecycleService(new server.PrismaLifecycleRepository(db));
      const exported = await lifecycle.exportOrganization(owner, org.id, {}, randomUUID());
      seeded.organizations[org.key] = { id: org.id, subject: org.subject, projects, requirementsInFirstProject: 2, exportBytes: JSON.stringify(exported).length };
    }
    out(seeded);
  } else if (mode === 'verify') {
    const checks = [];
    const check = async (name, fn) => { try { const detail = await fn(); checks.push({ name, passed: true, ...(detail ? { detail } : {}) }); } catch (error) { checks.push({ name, passed: false, detail: String(error.message).slice(0, 300) }); } };
    const repositories = [['workflow', 'PrismaWorkflowRepository'], ['team', 'PrismaTeamRepository'], ['invitations', 'PrismaInvitationRepository'], ['lifecycle', 'PrismaLifecycleRepository'],
      ['ai', 'PrismaAiRepository'], ['organization directory', 'PrismaOrganizationDirectory'], ['evidence journal', 'PrismaEvidenceJournalRepository']];
    for (const [label, cls] of repositories) await check(`assertRuntime passes on the restored database: ${label}`, async () => { await new server[cls](db).assertRuntime(); });
    await check('runtime role is neither superuser nor BYPASSRLS', async () => {
      const [r] = await db.$queryRawUnsafe('SELECT r.rolsuper, r.rolbypassrls, current_user AS who FROM pg_roles r WHERE r.rolname = current_user');
      if (r.rolsuper || r.rolbypassrls) throw new Error('elevated role');
      return r.who;
    });
    await check('without a tenant context the runtime role sees no organization rows (RLS effective)', async () => {
      const [p] = await db.$queryRawUnsafe('SELECT count(*)::int AS n FROM "Project"'), [o] = await db.$queryRawUnsafe('SELECT count(*)::int AS n FROM "Organization"');
      if (p.n !== 0 || o.n !== 0) throw new Error(`visible without context: projects=${p.n} organizations=${o.n}`);
    });
    await check('the runtime role cannot disable row security', async () => {
      let refused = false;
      try { await db.$transaction(async tx => { await tx.$executeRawUnsafe('SET LOCAL row_security = off'); await tx.$queryRawUnsafe('SELECT count(*) FROM "Project"'); }); } catch { refused = true; }
      if (!refused) throw new Error('row_security=off was accepted for an RLS-protected table');
    });
    const A = input.seeded.organizations.A, B = input.seeded.organizations.B;
    const a = { issuer: input.issuer, subject: A.subject };
    await check('org A owner reads the restored projects through the service', async () => {
      const list = await service.list(a, A.id);
      if (list.projects.length !== A.projects.length) throw new Error(`expected ${A.projects.length}, got ${list.projects.length}`);
      const first = await service.get(a, A.id, A.projects[0]);
      if (first.requirements.length !== A.requirementsInFirstProject || first.assessments.length !== 1) throw new Error('restored project content differs');
      return `${list.projects.length} projects`;
    });
    await check('org A cannot read an org B project after restore (tenant isolation)', async () => {
      let denied = false;
      try { await service.get(a, A.id, B.projects[0]); } catch (error) { denied = [403, 404].includes(error.status); }
      if (!denied) throw new Error('foreign project was readable');
    });
    await check('an ordinary write succeeds on the restored database', async () => {
      const p = await service.get(a, A.id, A.projects[1]);
      await service.command(a, A.id, A.projects[1], { expectedRevision: p.revision, type: 'requirement.add', input: { title: 'Post-restore write', acceptance: 'The restored database accepts changes.' } }, randomUUID());
    });
    out({ checks });
  } else throw new Error('Unknown mode');
} catch (error) {
  process.stderr.write(`${String(error.message).slice(0, 500)}\n`);
  process.exitCode = 1;
} finally { await db.$disconnect(); }
