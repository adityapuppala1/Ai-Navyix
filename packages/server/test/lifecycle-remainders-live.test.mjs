import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { LifecycleService, PrismaLifecycleRepository } from '../src/lifecycle.mjs';
import { WorkflowService } from '../src/service.mjs';
import { PrismaWorkflowRepository } from '../src/repository.mjs';
import { processErasure } from '../../../apps/api/scripts/process-member-erasure.mjs';
const strict = process.env.NAVYIX_REQUIRE_INTEGRATION === '1';
const live = process.env.NAVYIX_TEST_DB_CONFIRM === 'disposable' && process.env.NAVYIX_TEST_ADMIN_URL && process.env.NAVYIX_TEST_DATABASE_URL;
const require = createRequire(new URL('../../../apps/api/package.json', import.meta.url));
test('live PostgreSQL lifecycle remainders: ownership transfer, restore, member erasure request + operator processing, export above 3.5 MB', {
  skip: !live && !strict ? 'Disposable PostgreSQL unavailable; lifecycle remainder SQL NOT executed' : false
}, async t => {
  assert.ok(live, 'Use only a migrated disposable database.');
  const { PrismaClient } = require('@prisma/client');
  const admin = new PrismaClient({ datasourceUrl: process.env.NAVYIX_TEST_ADMIN_URL }), db = new PrismaClient({ datasourceUrl: process.env.NAVYIX_TEST_DATABASE_URL });
  const suffix = randomUUID().slice(0, 8), issuer = `https://remainders-${suffix}.example`;
  const orgs = [randomUUID(), randomUUID()];
  const [owner, adminUser, viewer, leaver, shared, foreign, spare] = Array.from({ length: 7 }, () => randomUUID());
  const email = id => `${id}@remainders.test`;
  const p = id => ({ issuer, subject: id });
  const repo = new PrismaLifecycleRepository(db), life = new LifecycleService(repo), workflow = new WorkflowService(new PrismaWorkflowRepository(db));
  const row = async (id, as) => (await life.members(p(as), orgs[0])).members.find(m => m.userId === id);
  const act = async (actor, id, action, key = randomUUID()) => life.changeMember(p(actor), orgs[0], id, action, { expectedRevision: (await row(id, actor)).revision }, key);
  const roleOf = async id => (await admin.membership.findFirst({ where: { orgId: orgs[0], userId: id } })).role;
  const owners = () => admin.membership.count({ where: { orgId: orgs[0], role: 'OWNER', active: true } });
  try {
    await repo.assertRuntime();
    for (const id of [owner, adminUser, viewer, leaver, shared, foreign, spare]) await admin.user.create({ data: { id, oidcIssuer: issuer, oidcSubject: id, email: email(id) } });
    for (const [i, id] of orgs.entries()) await admin.organization.create({ data: { id, name: `Remainders ${i}`, slug: `rem-${i}-${suffix}` } });
    for (const [userId, role] of [[owner, 'OWNER'], [adminUser, 'ADMIN'], [viewer, 'VIEWER'], [leaver, 'CONTRIBUTOR'], [shared, 'VIEWER'], [spare, 'VIEWER']])
      await admin.membership.create({ data: { id: randomUUID(), orgId: orgs[0], userId, role } });
    await admin.membership.create({ data: { id: randomUUID(), orgId: orgs[1], userId: foreign, role: 'OWNER' } });
    await admin.membership.create({ data: { id: randomUUID(), orgId: orgs[1], userId: shared, role: 'VIEWER' } });
    const input = { name: 'Remainders project', goal: 'Verify lifecycle remainders', owner: 'Synthetic owner', environment: 'staging' };
    const project = (await workflow.create(p(owner), orgs[0], input, randomUUID())).projectId;
    await admin.projectMembership.create({ data: { orgId: orgs[0], projectId: project, userId: viewer, role: 'VIEWER' } });
    await admin.$executeRawUnsafe(`INSERT INTO navyix_invitations.invitation(org_id,email,role,token_hash,created_by,expires_at,state,accepted_by,accepted_at)
      VALUES($1::uuid,$2,'CONTRIBUTOR',$3,$4::uuid,now()+interval '1 hour','accepted',$5::uuid,now())`, orgs[0], email(leaver), 'c'.repeat(64), owner, leaver);

    await t.test('listing exposes server-computed transfer/restore/erasure flags for owners only', async () => {
      const mine = await row(adminUser, owner);
      assert.equal(mine.transferable, true); assert.equal(mine.restorable, false); assert.equal(mine.erasable, false); assert.equal(mine.erasure, null);
      assert.equal((await row(owner, owner)).transferable, false, 'never to yourself');
      assert.equal((await row(viewer, adminUser)).transferable, false, 'administrators see no owner-only controls');
    });
    await t.test('ownership transfer: owner only, never to self, owner or inactive member; atomic hand-over keeps one owner; audited', async () => {
      await assert.rejects(act(adminUser, viewer, 'transfer-ownership'), e => e.status === 404);
      await assert.rejects(life.changeMember(p(owner), orgs[0], owner, 'transfer-ownership', { expectedRevision: 0 }, randomUUID()), e => e.code === 'SELF_CHANGE');
      await act(owner, spare, 'suspend');
      await assert.rejects(act(owner, spare, 'transfer-ownership'), e => e.code === 'INVALID_TRANSITION');
      await assert.rejects(life.changeMember(p(owner), orgs[0], adminUser, 'transfer-ownership', { expectedRevision: 7 }, randomUUID()), e => e.code === 'CONFLICT');
      const key = randomUUID(), done = await act(owner, adminUser, 'transfer-ownership', key);
      assert.equal(done.role, 'OWNER'); assert.equal(done.previousOwnerRole, 'ADMIN');
      assert.equal(await roleOf(adminUser), 'OWNER'); assert.equal(await roleOf(owner), 'ADMIN'); assert.equal(await owners(), 1);
      // Authority is rechecked before replay: the former owner (now ADMIN) cannot even replay the transfer.
      await assert.rejects(life.changeMember(p(owner), orgs[0], adminUser, 'transfer-ownership', { expectedRevision: 0 }, key), e => e.status === 404);
      await assert.rejects(life.exportOrganization(p(owner), orgs[0], {}, randomUUID()), e => e.status === 404);
      await assert.rejects(act(owner, adminUser, 'suspend'), e => e.code === 'ROLE_FORBIDDEN');
      const audit = await admin.auditEvent.findFirst({ where: { orgId: orgs[0], action: 'organization.ownership.transfer' } });
      assert.equal(audit.actorId, owner); assert.equal(audit.entityId, adminUser); assert.equal(audit.metadata.previousOwnerId, owner);
      // Hand it back so the rest of the suite runs as the original owner.
      const back = await act(adminUser, owner, 'transfer-ownership');
      assert.equal(back.role, 'OWNER'); assert.equal(await roleOf(adminUser), 'ADMIN'); assert.equal(await owners(), 1);
      await act(owner, spare, 'reactivate');
    });
    await t.test('concurrent transfers by one owner to two members: exactly one wins and the organization keeps exactly one owner', async () => {
      const [a, b] = [await row(viewer, owner), await row(spare, owner)];
      const results = await Promise.allSettled([
        life.changeMember(p(owner), orgs[0], viewer, 'transfer-ownership', { expectedRevision: a.revision }, randomUUID()),
        life.changeMember(p(owner), orgs[0], spare, 'transfer-ownership', { expectedRevision: b.revision }, randomUUID())]);
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, JSON.stringify(results.map(r => r.reason?.code ?? r.status)));
      assert.ok(results.filter(r => r.status === 'rejected').every(r => [404, 409].includes(r.reason.status)));
      assert.equal(await owners(), 1); assert.equal(await roleOf(owner), 'ADMIN');
      const winner = results[0].status === 'fulfilled' ? viewer : spare;
      await act(winner, owner, 'transfer-ownership');
      await admin.membership.updateMany({ where: { orgId: orgs[0], userId: winner }, data: { role: 'VIEWER' } });
      assert.equal(await owners(), 1); assert.equal(await roleOf(owner), 'OWNER');
    });
    await t.test('restore: owner only, removed members only, back as VIEWER without project access; audited and effective next request', async () => {
      await act(owner, viewer, 'remove');
      await assert.rejects(workflow.list(p(viewer), orgs[0]), e => e.status === 404);
      await assert.rejects(act(adminUser, viewer, 'restore'), e => e.status === 404);
      await assert.rejects(act(owner, spare, 'restore'), e => e.code === 'INVALID_TRANSITION');
      assert.equal((await row(viewer, owner)).restorable, true);
      const restored = await act(owner, viewer, 'restore');
      assert.equal(restored.status, 'active'); assert.equal(restored.role, 'VIEWER');
      assert.equal(await admin.projectMembership.count({ where: { orgId: orgs[0], userId: viewer, active: true } }), 0, 'project grants stay revoked');
      assert.equal((await workflow.list(p(viewer), orgs[0])).projects.length, 0);
      assert.equal(await admin.auditEvent.count({ where: { orgId: orgs[0], action: 'organization.member.restore', entityId: viewer } }), 1);
    });
    let erasureId;
    await t.test('erasure request: owner only, removed members only, one live request, blocks restore, cancellable', async () => {
      await assert.rejects(life.requestErasure(p(owner), orgs[0], leaver, { expectedRevision: 0, reason: 'left' }, randomUUID()), e => e.code === 'INVALID_TRANSITION');
      await act(owner, leaver, 'remove');
      const rev = (await row(leaver, owner)).revision;
      await assert.rejects(life.requestErasure(p(adminUser), orgs[0], leaver, { expectedRevision: rev, reason: 'left' }, randomUUID()), e => e.status === 404);
      await assert.rejects(life.requestErasure(p(owner), orgs[0], leaver, { expectedRevision: rev + 5, reason: 'left' }, randomUUID()), e => e.code === 'CONFLICT');
      const first = await life.requestErasure(p(owner), orgs[0], leaver, { expectedRevision: rev, reason: 'Left the company' }, randomUUID());
      assert.equal(first.state, 'requested'); assert.equal(first.revision, rev + 1);
      const listed = await row(leaver, owner);
      assert.equal(listed.erasure.state, 'requested'); assert.equal(listed.restorable, false); assert.equal(listed.erasable, false);
      await assert.rejects(life.requestErasure(p(owner), orgs[0], leaver, { expectedRevision: rev + 1, reason: 'again' }, randomUUID()), e => e.code === 'ERASURE_RECORDED');
      await assert.rejects(act(owner, leaver, 'restore'), e => e.code === 'ERASURE_RECORDED');
      assert.equal((await life.cancelErasure(p(owner), orgs[0], first.erasureRequestId, {}, randomUUID())).state, 'cancelled');
      await assert.rejects(life.cancelErasure(p(owner), orgs[0], first.erasureRequestId, {}, randomUUID()), e => e.code === 'INVALID_TRANSITION');
      await assert.rejects(life.cancelErasure(p(foreign), orgs[0], first.erasureRequestId, {}, randomUUID()), e => e.status === 404);
      erasureId = (await life.requestErasure(p(owner), orgs[0], leaver, { expectedRevision: (await row(leaver, owner)).revision, reason: 'Left the company' }, randomUUID())).erasureRequestId;
      assert.deepEqual((await admin.auditEvent.findMany({ where: { orgId: orgs[0], entityType: 'MemberErasureRequest' }, orderBy: { createdAt: 'asc' } })).map(a => a.action),
        ['organization.member.erasure.request', 'organization.member.erasure.cancel', 'organization.member.erasure.request']);
    });
    await t.test('runtime role cannot read erasure requests, complete one, or run the operator script', async () => {
      await assert.rejects(db.$queryRawUnsafe('SELECT * FROM navyix_lifecycle.erasure_request'));
      await assert.rejects(db.$executeRawUnsafe(`UPDATE navyix_lifecycle.erasure_request SET state='completed',completed_at=now()`));
      await assert.rejects(processErasure(db, { request: erasureId, execute: false }), /RLS-exempt/);
    });
    await t.test('operator erasure: dry run, confirmations, cooling-off; pseudonymises identity and invitations; audit rows unchanged plus one completion row', async () => {
      const before = await admin.auditEvent.findMany({ where: { orgId: orgs[0] }, orderBy: { id: 'asc' } });
      const dry = await processErasure(admin, { request: erasureId, execute: false });
      assert.equal(dry.mode, 'dry-run'); assert.deepEqual(dry.plan, { identity: 'pseudonymise', otherMemberships: 0, invitations: 1, ciRegistrations: 0, aiCredentials: 0, aiUsageRows: 0 });
      assert.equal((await admin.user.findUnique({ where: { id: leaver } })).email, email(leaver), 'dry run changes nothing');
      await assert.rejects(processErasure(admin, { request: erasureId, execute: true, confirmUser: viewer }, { confirmOrg: orgs[0] }), /Confirmation/);
      await assert.rejects(processErasure(admin, { request: erasureId, execute: true, confirmUser: leaver }, { confirmOrg: orgs[1] }), /Confirmation/);
      await assert.rejects(processErasure(admin, { request: erasureId, execute: true, confirmUser: leaver }, { confirmOrg: orgs[0] }), /cooling-off/);
      const done = await processErasure(admin, { request: erasureId, execute: true, confirmUser: leaver, allowEarly: true }, { confirmOrg: orgs[0] });
      assert.equal(done.mode, 'executed'); assert.deepEqual(done.erased, { invitations: 1, identity: 1, request: 1 });
      const user = await admin.user.findUnique({ where: { id: leaver } });
      assert.match(user.email, /^erased-[a-f0-9]{32}@erased\.invalid$/); assert.equal(user.oidcIssuer, 'urn:navyix:erased'); assert.equal(user.oidcSubject, leaver); assert.equal(user.active, false);
      const [inv] = await admin.$queryRawUnsafe('SELECT email FROM navyix_invitations.invitation WHERE org_id=$1::uuid AND accepted_by=$2::uuid', orgs[0], leaver);
      assert.match(inv.email, /^erased-[a-f0-9]{32}@erased\.invalid$/);
      const after = await admin.auditEvent.findMany({ where: { orgId: orgs[0] }, orderBy: { id: 'asc' } });
      assert.deepEqual(after.filter(a => before.some(b => b.id === a.id)), before, 'existing audit rows are byte-for-byte unchanged');
      const added = after.filter(a => !before.some(b => b.id === a.id));
      assert.deepEqual(added.map(a => [a.action, a.actorId, a.entityId]), [['organization.member.erasure.complete', null, erasureId]]);
      assert.ok(!JSON.stringify(added).includes(email(leaver)));
      // The old identity no longer maps: the same issuer/subject has no account and no access.
      await assert.rejects(workflow.list(p(leaver), orgs[0]), e => e.status === 404 || e.status === 401);
      const listed = await row(leaver, owner);
      assert.equal(listed.erasure.state, 'completed'); assert.equal(listed.restorable, false); assert.equal(listed.email, user.email);
      await assert.rejects(act(owner, leaver, 'restore'), e => e.code === 'ERASURE_RECORDED' || e.code === 'INVALID_TRANSITION');
      await assert.rejects(processErasure(admin, { request: erasureId, execute: true, confirmUser: leaver, allowEarly: true }, { confirmOrg: orgs[0] }), /open/);
    });
    await t.test('operator erasure keeps an identity that another organization still uses (retain-shared)', async () => {
      await act(owner, shared, 'remove');
      const id = (await life.requestErasure(p(owner), orgs[0], shared, { expectedRevision: (await row(shared, owner)).revision, reason: 'Org A only' }, randomUUID())).erasureRequestId;
      const done = await processErasure(admin, { request: id, execute: true, confirmUser: shared, allowEarly: true }, { confirmOrg: orgs[0] });
      assert.equal(done.plan.identity, 'retain-shared'); assert.equal(done.erased.identity, 0);
      const user = await admin.user.findUnique({ where: { id: shared } });
      assert.equal(user.email, email(shared)); assert.equal(user.active, true);
      assert.equal((await admin.membership.findFirst({ where: { orgId: orgs[1], userId: shared } })).active, true, 'the other organization is untouched');
      // Org A now only sees the pseudonym (member list and export); org B still sees the real email.
      const pseudonym = `erased-${shared.replaceAll('-', '')}@erased.invalid`;
      assert.equal((await row(shared, owner)).email, pseudonym);
      const exported = await life.exportOrganization(p(owner), orgs[0], {}, randomUUID());
      assert.equal(exported.members.find(m => m.userId === shared).email, pseudonym);
      assert.ok(!JSON.stringify(exported).includes(email(shared)), 'the real email appears nowhere in org A’s export');
      assert.equal((await life.members(p(foreign), orgs[1])).members.find(m => m.userId === shared).email, email(shared));
      assert.equal((await life.exportOrganization(p(foreign), orgs[1], {}, randomUUID())).members.find(m => m.userId === shared).email, email(shared));
    });
    await t.test('export above 3.5 MB: one audited, consistent, paged document; pages refused without an audited header; ceiling enforced', async () => {
      for (let n = 0; n < 5; n++) {
        const sid = `ASM-9${String(n).padStart(2, '0')}`;
        await admin.$executeRawUnsafe(`INSERT INTO public."WorkflowSnapshot"("orgId","projectId",id,"actorId",data)
          VALUES($1::uuid,$2::uuid,$3,$4::uuid,jsonb_build_object('id',$3::text,'projectId',$2::text,'advisory',true,'pad',repeat('x',900000)))`, orgs[0], project, sid, owner);
      }
      const exportsBefore = await admin.auditEvent.count({ where: { orgId: orgs[0], action: 'organization.export' } });
      const key = randomUUID(), doc = await life.exportOrganization(p(owner), orgs[0], {}, key);
      const bytes = Buffer.byteLength(JSON.stringify(doc));
      assert.ok(bytes > 3_500_000, `export is ${bytes} bytes`);
      assert.equal(doc.format, 'navyix-organization-export/2'); assert.equal(doc.requestId, key);
      assert.equal(doc.savedAssessments.length, 5); assert.deepEqual(doc.projects.map(x => x.id), [project]);
      assert.equal(doc.members.length, 6); assert.ok(doc.erasureRequests.length >= 3);
      const text = JSON.stringify(doc);
      assert.ok(!text.includes(email(leaver)), 'erased email is not exported'); assert.ok(!text.includes(orgs[1])); assert.ok(!text.includes('c'.repeat(64)));
      assert.equal(await admin.auditEvent.count({ where: { orgId: orgs[0], action: 'organization.export' } }), exportsBefore + 1);
      const audit = await admin.auditEvent.findFirst({ where: { orgId: orgs[0], action: 'organization.export' }, orderBy: { createdAt: 'desc' } });
      assert.equal(audit.metadata.requestId, key); assert.ok(audit.metadata.storedBytes > 4_000_000);
      // A page cannot be read outside a transaction that wrote this caller's export audit row.
      await assert.rejects(repo.execute(p(owner), 'export.page', orgs[0], { section: 'projects', after: null, limit: 4 }, randomUUID()), e => e.status === 404);
      await assert.rejects(repo.execute(p(foreign), 'export.page', orgs[0], { section: 'projects', after: null, limit: 4 }, key), e => e.status === 404);
      await assert.rejects(life.exportOrganization(p(foreign), orgs[0], {}, randomUUID()), e => e.status === 404);
      for (let n = 5; n < 14; n++) {
        const sid = `ASM-9${String(n).padStart(2, '0')}`;
        await admin.$executeRawUnsafe(`INSERT INTO public."WorkflowSnapshot"("orgId","projectId",id,"actorId",data)
          VALUES($1::uuid,$2::uuid,$3,$4::uuid,jsonb_build_object('id',$3::text,'projectId',$2::text,'advisory',true,'pad',repeat('x',900000)))`, orgs[0], project, sid, owner);
      }
      await assert.rejects(life.exportOrganization(p(owner), orgs[0], {}, randomUUID()), e => e.status === 413 && e.code === 'EXPORT_TOO_LARGE');
      assert.equal(await admin.auditEvent.count({ where: { orgId: orgs[0], action: 'organization.export' } }), exportsBefore + 1, 'a refused export is not audited');
    });
  } finally {
    try {
      for (const sql of ['DELETE FROM navyix_lifecycle.request WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_lifecycle.erasure_request WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM navyix_lifecycle.member_status WHERE org_id=ANY($1::uuid[])', 'DELETE FROM navyix_lifecycle.deletion_request WHERE org_id=ANY($1::uuid[])',
        'DELETE FROM navyix_invitations.invitation WHERE org_id=ANY($1::uuid[])', 'DELETE FROM public."WorkflowSnapshot" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."WorkflowCommand" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."WorkflowState" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."ProjectMembership" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."Project" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."AuditEvent" WHERE "orgId"=ANY($1::uuid[])', 'DELETE FROM public."Membership" WHERE "orgId"=ANY($1::uuid[])',
        'DELETE FROM public."Organization" WHERE id=ANY($1::uuid[])']) await admin.$executeRawUnsafe(sql, orgs);
      await admin.user.deleteMany({ where: { id: { in: [owner, adminUser, viewer, leaver, shared, foreign, spare] } } });
    } finally { await db.$disconnect(); await admin.$disconnect(); }
  }
});
