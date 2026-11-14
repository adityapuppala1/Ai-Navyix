import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { LifecycleService, PrismaLifecycleRepository } from '../src/lifecycle.mjs';
import { WorkflowService } from '../src/service.mjs';
import { PrismaWorkflowRepository } from '../src/repository.mjs';
import { processDeletion } from '../../../apps/api/scripts/process-deletion-request.mjs';
const strict = process.env.NAVYIX_REQUIRE_INTEGRATION === '1';
const live = process.env.NAVYIX_TEST_DB_CONFIRM === 'disposable' && process.env.NAVYIX_TEST_ADMIN_URL && process.env.NAVYIX_TEST_DATABASE_URL;
const require = createRequire(new URL('../../../apps/api/package.json', import.meta.url));
test('live PostgreSQL organization lifecycle: suspension, removal, last owner, usage, export, deletion request and operator purge', {
  skip: !live && !strict ? 'Disposable PostgreSQL unavailable; lifecycle SQL NOT executed' : false
}, async t => {
  assert.ok(live, 'Use only a migrated disposable database.');
  const { PrismaClient } = require('@prisma/client');
  const admin = new PrismaClient({ datasourceUrl: process.env.NAVYIX_TEST_ADMIN_URL }), db = new PrismaClient({ datasourceUrl: process.env.NAVYIX_TEST_DATABASE_URL });
  const suffix = randomUUID().slice(0, 8), issuer = `https://lifecycle-${suffix}.example`;
  const orgs = [randomUUID(), randomUUID()], slugs = [`life-a-${suffix}`, `life-b-${suffix}`];
  const [owner, adminUser, viewer, contributor, foreign, owner2] = Array.from({ length: 6 }, () => randomUUID());
  const p = id => ({ issuer, subject: id });
  const repo = new PrismaLifecycleRepository(db), life = new LifecycleService(repo), workflow = new WorkflowService(new PrismaWorkflowRepository(db));
  const rev = async (id, as = owner) => (await life.members(p(as), orgs[0])).members.find(m => m.userId === id);
  const change = async (actor, id, action, key = randomUUID()) => life.changeMember(p(actor), orgs[0], id, action, { expectedRevision: (await rev(id, actor)).revision }, key);
  try {
    await repo.assertRuntime();
    for (const id of [owner, adminUser, viewer, contributor, foreign, owner2]) await admin.user.create({ data: { id, oidcIssuer: issuer, oidcSubject: id, email: `${id}@example.test` } });
    for (const [i, id] of orgs.entries()) await admin.organization.create({ data: { id, name: `Lifecycle ${i}`, slug: slugs[i] } });
    for (const [userId, role] of [[owner, 'OWNER'], [adminUser, 'ADMIN'], [viewer, 'VIEWER'], [contributor, 'CONTRIBUTOR']])
      await admin.membership.create({ data: { id: randomUUID(), orgId: orgs[0], userId, role } });
    await admin.membership.create({ data: { id: randomUUID(), orgId: orgs[1], userId: foreign, role: 'OWNER' } });
    const input = { name: 'Lifecycle project', goal: 'Verify lifecycle boundaries', owner: 'Synthetic owner', environment: 'staging' };
    const project = (await workflow.create(p(owner), orgs[0], input, randomUUID())).projectId;
    const foreignProject = (await workflow.create(p(foreign), orgs[1], input, randomUUID())).projectId;
    await admin.projectMembership.create({ data: { orgId: orgs[0], projectId: project, userId: viewer, role: 'VIEWER' } });
    // A second project where the contributor is the only project administrator.
    const soleProject = randomUUID();
    await admin.project.create({ data: { id: soleProject, orgId: orgs[0], name: 'Sole admin', key: soleProject } });
    await admin.projectMembership.create({ data: { orgId: orgs[0], projectId: soleProject, userId: contributor, role: 'ADMIN' } });
    await admin.$executeRawUnsafe(`INSERT INTO navyix_invitations.invitation(org_id,email,role,token_hash,created_by,expires_at)
      VALUES($1::uuid,'pending@example.test','VIEWER',$2,$3::uuid,now()+interval '1 hour')`, orgs[0], 'a'.repeat(64), owner);

    await t.test('owners/admins list members; viewers and foreign owners are denied', async () => {
      const page = await life.members(p(owner), orgs[0]);
      assert.equal(page.members.length, 4); assert.equal(page.actorRole, 'OWNER');
      assert.equal(page.members.find(m => m.userId === owner).changeable, false);
      assert.equal((await life.members(p(adminUser), orgs[0])).members.find(m => m.userId === owner).changeable, false);
      await assert.rejects(life.members(p(viewer), orgs[0]), e => e.status === 404);
      await assert.rejects(life.members(p(foreign), orgs[0]), e => e.status === 404);
      await assert.rejects(life.usage(p(owner), orgs[1]), e => e.status === 404);
    });
    await t.test('usage is counted from real rows', async () => {
      const u = Object.fromEntries((await life.usage(p(adminUser), orgs[0])).usage.map(x => [x.key, x]));
      assert.equal(u.projects.used, 2); assert.equal(u.projects.limit, 100); assert.equal(u.activeMembers.used, 4);
      assert.equal(u.pendingInvitations.used, 1); assert.equal(u.pendingInvitations.limit, 50);
    });
    await t.test('suspension takes effect on the next request, is idempotent by request ID and audited', async () => {
      assert.equal((await workflow.list(p(viewer), orgs[0])).projects.length, 1);
      const key = randomUUID(), first = await change(owner, viewer, 'suspend', key);
      assert.equal(first.status, 'suspended'); assert.equal(first.revision, 1);
      await assert.rejects(workflow.list(p(viewer), orgs[0]), e => e.status === 404);
      await assert.rejects(workflow.get(p(viewer), orgs[0], project), e => e.status === 404);
      assert.deepEqual(await life.changeMember(p(owner), orgs[0], viewer, 'suspend', { expectedRevision: 0 }, key), first);
      await assert.rejects(life.changeMember(p(owner), orgs[0], viewer, 'remove', { expectedRevision: 0 }, key), e => e.status === 409);
      await assert.rejects(life.changeMember(p(owner), orgs[0], viewer, 'reactivate', { expectedRevision: 0 }, randomUUID()), e => e.code === 'CONFLICT');
      await assert.rejects(change(owner, viewer, 'suspend'), e => e.code === 'INVALID_TRANSITION');
      assert.equal(await admin.auditEvent.count({ where: { orgId: orgs[0], action: 'organization.member.suspend', entityId: viewer } }), 1);
      const back = await change(owner, viewer, 'reactivate');
      assert.equal(back.status, 'active'); assert.equal((await workflow.list(p(viewer), orgs[0])).projects.length, 1);
    });
    await t.test('administrators cannot change owners or administrators; nobody changes themselves', async () => {
      await assert.rejects(change(adminUser, owner, 'suspend'), e => e.code === 'ROLE_FORBIDDEN');
      await assert.rejects(change(adminUser, adminUser, 'suspend'), e => e.code === 'SELF_CHANGE');
    });
    await t.test('the last active owner cannot be suspended or removed; with a second owner the self rule still applies', async () => {
      await assert.rejects(change(owner, owner, 'suspend'), e => e.code === 'LAST_OWNER');
      await assert.rejects(change(owner, owner, 'remove'), e => e.code === 'LAST_OWNER');
      await admin.membership.create({ data: { id: randomUUID(), orgId: orgs[0], userId: owner2, role: 'OWNER' } });
      await assert.rejects(change(owner, owner, 'suspend'), e => e.code === 'SELF_CHANGE');
      const suspended = await change(owner2, owner, 'suspend');
      assert.equal(suspended.status, 'suspended');
      // The suspended owner immediately loses lifecycle authority, including replays of earlier results.
      await assert.rejects(life.usage(p(owner), orgs[0]), e => e.status === 404);
      await assert.rejects(change(owner2, owner2, 'suspend'), e => e.code === 'LAST_OWNER');
      await change(owner2, owner, 'reactivate');
    });
    await t.test('a suspended administrator cannot replay an earlier successful change', async () => {
      const key = randomUUID(); await change(adminUser, viewer, 'suspend', key);
      await change(owner, adminUser, 'suspend');
      await assert.rejects(life.changeMember(p(adminUser), orgs[0], viewer, 'suspend', { expectedRevision: 2 }, key), e => e.status === 404);
      await change(owner, adminUser, 'reactivate'); await change(owner, viewer, 'reactivate');
    });
    await t.test('removal refuses to orphan a project, then revokes organization and project access permanently', async () => {
      await assert.rejects(change(owner, contributor, 'remove'), e => e.code === 'SOLE_PROJECT_ADMIN');
      const removed = await change(owner, viewer, 'remove');
      assert.equal(removed.status, 'removed');
      assert.equal(await admin.projectMembership.count({ where: { orgId: orgs[0], userId: viewer, active: true } }), 0);
      await assert.rejects(workflow.list(p(viewer), orgs[0]), e => e.status === 404);
      await assert.rejects(change(owner, viewer, 'reactivate'), e => e.code === 'INVALID_TRANSITION');
      assert.equal((await rev(viewer)).changeable, false);
    });
    await t.test('foreign organizations cannot target members across the tenant boundary', async () => {
      await assert.rejects(life.changeMember(p(foreign), orgs[0], contributor, 'suspend', { expectedRevision: 0 }, randomUUID()), e => e.status === 404);
      await assert.rejects(life.changeMember(p(foreign), orgs[1], contributor, 'suspend', { expectedRevision: 0 }, randomUUID()), e => e.status === 404);
      await assert.rejects(life.exportOrganization(p(foreign), orgs[0], {}, randomUUID()), e => e.status === 404);
    });
    await t.test('owner-only export contains the organization’s records only, no token hashes, and is audited', async () => {
      await assert.rejects(life.exportOrganization(p(adminUser), orgs[0], {}, randomUUID()), e => e.status === 404);
      const key = randomUUID(), doc = await life.exportOrganization(p(owner), orgs[0], {}, key);
      assert.equal(doc.format, 'navyix-organization-export/2'); assert.equal(doc.requestId, key); assert.equal(doc.organization.id, orgs[0]);
      assert.deepEqual(doc.projects.map(x => x.id).sort(), [project, soleProject].sort());
      const text = JSON.stringify(doc);
      assert.ok(!text.includes(foreignProject)); assert.ok(!text.includes(foreign)); assert.ok(!text.includes('a'.repeat(64))); assert.ok(!/tokenHash|token_hash/.test(text));
      assert.equal(doc.invitations.length, 1);
      assert.equal(await admin.auditEvent.count({ where: { orgId: orgs[0], action: 'organization.export' } }), 1);
    });
    let requestId;
    await t.test('deletion is an owner-confirmed request record that can be cancelled; nothing is deleted', async () => {
      await assert.rejects(life.requestDeletion(p(owner), orgs[0], { reason: 'closing', confirmSlug: slugs[1] }, randomUUID()), e => e.status === 400);
      await assert.rejects(life.requestDeletion(p(adminUser), orgs[0], { reason: 'closing', confirmSlug: slugs[0] }, randomUUID()), e => e.status === 404);
      const first = await life.requestDeletion(p(owner), orgs[0], { reason: 'closing', confirmSlug: slugs[0] }, randomUUID());
      assert.equal(first.state, 'requested');
      await assert.rejects(life.requestDeletion(p(owner), orgs[0], { reason: 'again', confirmSlug: slugs[0] }, randomUUID()), e => e.status === 409);
      assert.equal((await life.usage(p(owner), orgs[0])).deletionRequest.id, first.deletionRequestId);
      assert.equal((await life.cancelDeletion(p(owner), orgs[0], first.deletionRequestId, {}, randomUUID())).state, 'cancelled');
      await assert.rejects(life.cancelDeletion(p(owner), orgs[0], first.deletionRequestId, {}, randomUUID()), e => e.code === 'INVALID_TRANSITION');
      requestId = (await life.requestDeletion(p(owner2), orgs[0], { reason: 'closing for real', confirmSlug: slugs[0] }, randomUUID())).deletionRequestId;
      assert.equal(await admin.organization.count({ where: { id: orgs[0] } }), 1);
    });
    await t.test('runtime role cannot read lifecycle tables, assume the executor, or run the purge', async () => {
      await assert.rejects(db.$queryRawUnsafe('SELECT * FROM navyix_lifecycle.member_status'));
      await assert.rejects(db.$queryRawUnsafe('SELECT * FROM navyix_lifecycle.deletion_request'));
      await assert.rejects(db.$executeRawUnsafe('SET ROLE navyix_lifecycle_executor'));
      await assert.rejects(processDeletion(db, { request: requestId, execute: false }), /RLS-exempt/);
    });
    await t.test('operator purge: dry run counts, confirmations and cooling-off enforced, then removes only that organization', async () => {
      const dry = await processDeletion(admin, { request: requestId, execute: false });
      assert.equal(dry.mode, 'dry-run'); assert.equal(dry.counts.Project, 2); assert.equal(await admin.organization.count({ where: { id: orgs[0] } }), 1);
      await assert.rejects(processDeletion(admin, { request: requestId, execute: true, confirmSlug: slugs[1] }, { confirmOrg: orgs[0] }), /Confirmation/);
      await assert.rejects(processDeletion(admin, { request: requestId, execute: true, confirmSlug: slugs[0] }, { confirmOrg: orgs[0] }), /cooling-off/);
      const done = await processDeletion(admin, { request: requestId, execute: true, confirmSlug: slugs[0], allowEarly: true }, { confirmOrg: orgs[0] });
      assert.equal(done.mode, 'executed'); assert.equal(done.deleted.Organization, 1);
      assert.equal(await admin.organization.count({ where: { id: orgs[0] } }), 0);
      assert.equal(await admin.auditEvent.count({ where: { orgId: orgs[0] } }), 0);
      assert.equal(await admin.organization.count({ where: { id: orgs[1] } }), 1);
      assert.equal((await workflow.list(p(foreign), orgs[1])).projects.length, 1);
      assert.equal(await admin.user.count({ where: { id: foreign } }), 1, 'identities in other organizations are kept');
      assert.equal(await admin.user.count({ where: { id: viewer } }), 0, 'orphaned identities are removed');
    });
  } finally {
    try {
      for (const sql of ['DELETE FROM navyix_lifecycle.request WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_lifecycle.member_status WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM navyix_lifecycle.deletion_request WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_invitations.invitation WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM public."WorkflowCommand" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."WorkflowState" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."ProjectMembership" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."Project" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."AuditEvent" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."Membership" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."Organization" WHERE id=ANY($1::uuid[])']) await admin.$executeRawUnsafe(sql, orgs);
      await admin.user.deleteMany({ where: { oidcIssuer: issuer } });
    } finally { await db.$disconnect(); await admin.$disconnect(); }
  }
});
