import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { LifecycleService, PrismaLifecycleRepository } from '../src/lifecycle.mjs';
import { TeamService, PrismaTeamRepository } from '../src/team.mjs';
import { AiAssistService, PrismaAiRepository } from '../src/ai-assist.mjs';
import { aiConfig, FakeProvider } from '../src/ai-providers.mjs';
import { WorkflowService } from '../src/service.mjs';
import { PrismaWorkflowRepository } from '../src/repository.mjs';
import { processErasure } from '../../../apps/api/scripts/process-member-erasure.mjs';
const strict = process.env.NAVYIX_REQUIRE_INTEGRATION === '1';
const live = process.env.NAVYIX_TEST_DB_CONFIRM === 'disposable' && process.env.NAVYIX_TEST_ADMIN_URL && process.env.NAVYIX_TEST_DATABASE_URL;
const require = createRequire(new URL('../../../apps/api/package.json', import.meta.url));
test('live PostgreSQL erasure display: person in orgs A and B, erased in A; A team list and AI records show the pseudonym, B shows the real email', {
  skip: !live && !strict ? 'Disposable PostgreSQL unavailable; erasure display SQL NOT executed' : false
}, async t => {
  assert.ok(live, 'Use only a migrated disposable database.');
  const { PrismaClient } = require('@prisma/client');
  const admin = new PrismaClient({ datasourceUrl: process.env.NAVYIX_TEST_ADMIN_URL }), db = new PrismaClient({ datasourceUrl: process.env.NAVYIX_TEST_DATABASE_URL });
  const suffix = randomUUID().slice(0, 8), issuer = `https://erasure-display-${suffix}.example`;
  const orgs = [randomUUID(), randomUUID()];
  const [ownerA, ownerB, person] = [randomUUID(), randomUUID(), randomUUID()];
  const email = id => `${id}@erasure-display.test`, pseudonym = `erased-${person.replaceAll('-', '')}@erased.invalid`;
  const p = id => ({ issuer, subject: id });
  const life = new LifecycleService(new PrismaLifecycleRepository(db)), team = new TeamService(new PrismaTeamRepository(db));
  const ai = new AiAssistService(new PrismaAiRepository(db), { config: aiConfig({ NAVYIX_AI_ENABLED: 'true', NAVYIX_API_ENABLED: 'true', NAVYIX_AI_PROVIDER: 'fake-lab', NODE_ENV: 'test' }), provider: new FakeProvider() });
  const workflow = new WorkflowService(new PrismaWorkflowRepository(db));
  const projects = [];
  const seedAi = async (org, project) => {
    const approval = randomUUID(), run = randomUUID();
    await admin.$executeRawUnsafe(`INSERT INTO navyix_ai.approval(id,org_id,project_id,sources,purposes,provider,model,region,retention,state,created_by,created_at)
      VALUES($1::uuid,$2::uuid,$3::uuid,ARRAY['requirements'],ARRAY['gap_review'],'fake','fake-model','local','Synthetic','active',$4::uuid,now())`, approval, org, project, person);
    await admin.$executeRawUnsafe(`INSERT INTO navyix_ai.run(id,org_id,project_id,actor_id,approval_id,purpose,provider,model,region,retention,request_id,request_hash,
        source_refs,source_chars,token_estimate,status,output,created_at,completed_at)
      VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,'gap_review','fake','fake-model','local','Synthetic',gen_random_uuid(),$6,'[]'::jsonb,0,1,'completed',
        '{"suggestions":[]}'::jsonb,now(),now())`, run, org, project, person, approval, 'a'.repeat(64));
    await admin.$executeRawUnsafe(`INSERT INTO navyix_ai.decision(run_id,item_id,org_id,actor_id,decision,decided_at) VALUES($1::uuid,'S1',$2::uuid,$3::uuid,'rejected',now())`, run, org, person);
    return run;
  };
  try {
    for (const id of [ownerA, ownerB, person]) await admin.user.create({ data: { id, oidcIssuer: issuer, oidcSubject: id, email: email(id) } });
    for (const [i, id] of orgs.entries()) await admin.organization.create({ data: { id, name: `Erasure display ${i}`, slug: `erd-${i}-${suffix}` } });
    for (const [org, owner] of [[orgs[0], ownerA], [orgs[1], ownerB]]) {
      await admin.membership.create({ data: { id: randomUUID(), orgId: org, userId: owner, role: 'OWNER' } });
      await admin.membership.create({ data: { id: randomUUID(), orgId: org, userId: person, role: 'CONTRIBUTOR' } });
      const input = { name: 'Erasure display project', goal: 'Verify erasure display', owner: 'Synthetic owner', environment: 'staging' };
      const project = (await workflow.create(p(owner), org, input, randomUUID())).projectId;
      await admin.projectMembership.create({ data: { orgId: org, projectId: project, userId: person, role: 'CONTRIBUTOR' } });
      projects.push({ org, owner, project, run: await seedAi(org, project) });
    }
    const views = async ({ org, owner, project, run }) => ({
      team: (await team.list(p(owner), org, project, { limit: 50 })).members.find(m => m.userId === person)?.email,
      approvals: (await ai.approvals(p(owner), org)).approvals.map(a => a.createdBy),
      runs: (await ai.runs(p(owner), org, project)).runs.map(r => r.createdBy),
      run: await ai.run(p(owner), org, project, run).then(r => [r.createdBy, ...r.decisions.map(d => d.decidedBy)])
    });
    await t.test('before erasure both organizations see the real email', async () => {
      for (const scope of projects) assert.deepEqual(await views(scope), { team: email(person), approvals: [email(person)], runs: [email(person)], run: [email(person), email(person)] });
    });
    await t.test('remove + erasure request in A, processed by the operator (identity retained for B)', async () => {
      const row = async () => (await life.members(p(ownerA), orgs[0])).members.find(m => m.userId === person);
      await life.changeMember(p(ownerA), orgs[0], person, 'remove', { expectedRevision: (await row()).revision }, randomUUID());
      const id = (await life.requestErasure(p(ownerA), orgs[0], person, { expectedRevision: (await row()).revision, reason: 'Left org A' }, randomUUID())).erasureRequestId;
      const done = await processErasure(admin, { request: id, execute: true, confirmUser: person, allowEarly: true }, { confirmOrg: orgs[0] });
      assert.equal(done.plan.identity, 'retain-shared');
      assert.equal((await admin.user.findUnique({ where: { id: person } })).email, email(person));
    });
    await t.test('A: team list (inactive grant) and AI approval/run/decision show only the pseudonym', async () => {
      const a = await views(projects[0]);
      assert.deepEqual(a, { team: pseudonym, approvals: [pseudonym], runs: [pseudonym], run: [pseudonym, pseudonym] });
      assert.ok(!JSON.stringify(await team.list(p(ownerA), orgs[0], projects[0].project, { limit: 50 })).includes(email(person)));
    });
    await t.test('B: the same person still shows the real email everywhere', async () => {
      assert.deepEqual(await views(projects[1]), { team: email(person), approvals: [email(person)], runs: [email(person)], run: [email(person), email(person)] });
    });
    await t.test('the runtime role cannot call the helper or read erasure rows', async () => {
      await assert.rejects(db.$queryRawUnsafe('SELECT navyix_lifecycle.member_email($1::uuid,$2::uuid,$3)', orgs[0], person, 'x'));
      await assert.rejects(db.$queryRawUnsafe('SELECT * FROM navyix_lifecycle.erasure_request'));
      const [fn] = await admin.$queryRawUnsafe(`SELECT o.rolname AS owner,p.prosecdef AS definer,p.proconfig::text AS config,
          has_function_privilege('navyix_runtime',p.oid,'EXECUTE') AS runtime,has_function_privilege('navyix_team_executor',p.oid,'EXECUTE') AS team,
          has_function_privilege('navyix_ai_executor',p.oid,'EXECUTE') AS ai,has_function_privilege('navyix_invitation_executor',p.oid,'EXECUTE') AS invitations
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles o ON o.oid=p.proowner WHERE n.nspname='navyix_lifecycle' AND p.proname='member_email'`);
      assert.deepEqual({ ...fn, config: undefined }, { owner: 'navyix_lifecycle_executor', definer: true, config: undefined, runtime: false, team: true, ai: true, invitations: false });
      assert.match(fn.config, /search_path=pg_catalog, ?pg_temp/); assert.match(fn.config, /row_security=on/);
    });
    await t.test('replaced functions keep owner, SECURITY DEFINER, search_path and the single runtime EXECUTE grant', async () => {
      const rows = await admin.$queryRawUnsafe(`SELECT n.nspname||'.'||p.proname AS name,o.rolname AS owner,p.prosecdef AS definer,p.proconfig::text AS config,
          has_function_privilege('navyix_runtime',p.oid,'EXECUTE') AS runtime,
          (SELECT count(*)::int FROM aclexplode(p.proacl) a WHERE a.grantee<>p.proowner AND a.privilege_type='EXECUTE') AS grants
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles o ON o.oid=p.proowner
        WHERE (n.nspname,p.proname) IN (('navyix_team','directory'),('navyix_ai','execute'),('navyix_lifecycle','execute')) ORDER BY 1`);
      assert.deepEqual(rows.map(r => [r.name, r.owner, r.definer, r.runtime, r.grants]), [
        ['navyix_ai.execute', 'navyix_ai_executor', true, true, 1], ['navyix_lifecycle.execute', 'navyix_lifecycle_executor', true, true, 1],
        ['navyix_team.directory', 'navyix_team_executor', true, true, 1]]);
      // PostgreSQL stores the setting as written by SET; the catalog prints a list with ', '.
      assert.deepEqual(rows.map(r => r.config.replaceAll(', ', ',').replaceAll('"', '')), ['{search_path=pg_catalog,pg_temp,row_security=on}', '{search_path=pg_catalog,pg_temp,row_security=on}', '{search_path=pg_catalog,row_security=on}']);
    });
  } finally {
    try {
      for (const sql of ['DELETE FROM navyix_ai.decision WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_ai.run WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM navyix_ai.approval WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM navyix_lifecycle.request WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_lifecycle.erasure_request WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM navyix_lifecycle.member_status WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_invitations.invitation WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM public."WorkflowCommand" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."WorkflowState" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."ProjectMembership" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."Project" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."AuditEvent" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."Membership" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."Organization" WHERE id=ANY($1::uuid[])']) await admin.$executeRawUnsafe(sql, orgs);
      await admin.user.deleteMany({ where: { id: { in: [ownerA, ownerB, person] } } });
    } finally { await db.$disconnect(); await admin.$disconnect(); }
  }
});
