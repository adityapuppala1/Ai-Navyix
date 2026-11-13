import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, org, requestId } from './support/fixtures.mjs';
import { lifecycleProxyTarget } from '../src/lifecycle-route.mjs';
import { LifecycleClient } from '../src/lifecycle-client.mjs';
const user = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const base = `/api/browser/api/orgs/${org}/lifecycle`;
const target = (path, method = 'GET') => lifecycleProxyTarget(new URL('https://navyix.test' + path), method);

test('proxy allowlist maps only fixed lifecycle routes with the right method', () => {
  assert.equal(target(`${base}/members?limit=50`), `/v1/orgs/${org}/lifecycle/members?limit=50`);
  assert.equal(target(`${base}/usage`), `/v1/orgs/${org}/lifecycle/usage`);
  for (const action of ['suspend', 'reactivate', 'remove']) assert.equal(target(`${base}/members/${user}/${action}`, 'POST'), `/v1/orgs/${org}/lifecycle/members/${user}/${action}`);
  assert.equal(target(`${base}/export`, 'POST'), `/v1/orgs/${org}/lifecycle/export`);
  assert.equal(target(`${base}/deletion-requests/${user}/cancel`, 'POST'), `/v1/orgs/${org}/lifecycle/deletion-requests/${user}/cancel`);
  assert.equal(target(`${base}/members/${user}/promote`, 'POST'), null);
  assert.equal(target(`/api/browser/api/orgs/${org}/projects`), null);
  for (const [path, method] of [[`${base}/members/${user}/suspend`, 'GET'], [`${base}/export`, 'GET'], [`${base}/usage`, 'POST']])
    assert.throws(() => target(path, method), e => e.status === 405);
  for (const path of [`${base}/members?limit=51`, `${base}/members?role=OWNER`, `${base}/usage?limit=1`, `${base}/members?after=x`])
    assert.throws(() => target(path), e => e.status === 400);
  assert.throws(() => target(`${base}/export?x=1`, 'POST'), e => e.status === 400);
});
test('lifecycle writes need the session, same origin, CSRF and a request ID; reads need the session', async () => {
  const f = fixture(); const l = await f.login();
  assert.equal((await f.req(`${base}/usage`)).status, 401);
  assert.equal((await f.req(`${base}/usage`, { headers: { cookie: l.sessionCookie } })).status, 200);
  const path = `${base}/members/${user}/suspend`;
  assert.equal((await f.post(path, l.sessionCookie, { expectedRevision: 0 }, { 'idempotency-key': requestId })).status, 403);
  assert.equal((await f.post(path, l.sessionCookie, { expectedRevision: 0 }, { 'x-navyix-csrf': l.details.csrfToken })).status, 400);
  assert.equal((await f.post(path, l.sessionCookie, { expectedRevision: 0 }, { 'x-navyix-csrf': l.details.csrfToken, 'idempotency-key': requestId, origin: 'https://evil.test' })).status, 403);
  assert.equal(f.calls.length, 1);
  const ok = await f.post(path, l.sessionCookie, { expectedRevision: 0 }, { 'x-navyix-csrf': l.details.csrfToken, 'idempotency-key': requestId });
  assert.equal(ok.status, 200);
  const call = f.calls.at(-1);
  assert.equal(call.url, `https://api.navyix.test/v1/orgs/${org}/lifecycle/members/${user}/suspend`);
  assert.equal(call.init.headers.authorization, 'Bearer server-only-token'); assert.equal(call.init.headers['idempotency-key'], requestId);
});
test('a lifecycle-only upstream status like 413 is forwarded, unknown statuses are not', async () => {
  for (const [status, expected] of [[413, 413], [409, 409], [500, 502]]) {
    const f = fixture({ fetcher: async () => Response.json({ error: { code: 'X' } }, { status }) }); const l = await f.login();
    const r = await f.post(`${base}/export`, l.sessionCookie, {}, { 'x-navyix-csrf': l.details.csrfToken, 'idempotency-key': requestId });
    assert.equal(r.status, expected);
  }
});

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const usage = (extra = {}) => ({ orgId: id(1), organizationName: 'Org', actorRole: 'OWNER', measuredAt: new Date().toISOString(),
  usage: ['projects', 'activeMembers', 'inactiveMembers', 'pendingInvitations', 'invitationRecords', 'savedAssessments', 'githubObservations', 'auditEvents']
    .map(key => ({ key, used: 1, limit: key === 'projects' ? 100 : null })), deletionRequest: null, ...extra });
const member = { userId: id(5), email: 'm@example.com', role: 'VIEWER', status: 'active', revision: 0, changeable: true, self: false, accountActive: true };
function client(custom) {
  const calls = []; let i = 100;
  const api = { authenticated: true, generation: 1, uuid: () => id(i++), request: async (path, init = {}) => {
    calls.push({ path, init });
    if (custom) { const value = await custom(path, init); if (value !== undefined) return value; }
    if (path.includes('/usage')) return usage();
    if (path.includes('/members?')) return { orgId: id(1), actorRole: 'OWNER', members: [member], next: null };
    if (path.endsWith('/export')) return { format: 'navyix-organization-export/1', requestId: init.key, organization: { id: id(1), slug: 'org' }, members: [], projects: [] };
    if (path.includes('/members/')) return { orgId: id(1), userId: id(5), status: 'suspended', revision: 1, requestId: init.key };
    return {};
  } };
  return { api, calls, client: new LifecycleClient(api) };
}
test('client validates members and usage and sends the listed revision with a retained retry key', async () => {
  let first = true;
  const f = client((path, init) => { if (init.method === 'POST' && first) { first = false; throw new Error('network'); } });
  await f.client.load(id(1));
  assert.equal(f.client.rows.length, 1); assert.equal(f.client.usage.items[0].limit, 100);
  await assert.rejects(f.client.change('suspend', id(5)));
  const original = structuredClone(f.calls.at(-1)); assert.ok(f.client.pending);
  assert.deepEqual(original.init.body, { expectedRevision: 0 });
  await assert.rejects(f.client.load(id(1)), e => e.code === 'PENDING_CHANGE');
  const r = await f.client.retry(); assert.equal(r.status, 'suspended'); assert.deepEqual(f.calls.at(-1), original); assert.equal(f.client.pending, null);
});
test('client refuses changes to protected rows, malformed responses and mismatched acknowledgements', async () => {
  const f = client((path) => path.includes('/members?') ? { orgId: id(1), actorRole: 'OWNER', members: [{ ...member, changeable: false }], next: null } : undefined);
  await f.client.load(id(1)); assert.throws(() => f.client.change('remove', id(5)), e => e.code === 'INVALID_INPUT');
  const bad = client(path => path.includes('/usage') ? usage({ usage: [] }) : undefined);
  await assert.rejects(bad.client.load(id(1)), e => e.code === 'INVALID_LIFECYCLE_RESPONSE');
  const forged = client(path => path.includes('/members?') ? { orgId: id(1), actorRole: 'VIEWER', members: [], next: null } : undefined);
  await assert.rejects(forged.client.load(id(1)), e => e.code === 'INVALID_LIFECYCLE_RESPONSE');
  const mismatch = client((path, init) => init.method === 'POST' ? { orgId: id(1), userId: id(5), status: 'removed', revision: 1, requestId: init.key } : undefined);
  await mismatch.client.load(id(1)); await assert.rejects(mismatch.client.change('suspend', id(5)), e => e.code === 'INVALID_LIFECYCLE_RESPONSE');
  assert.ok(mismatch.client.pending, 'an unconfirmed write keeps its original retry');
});
test('known 4xx answers clear the pending change; export validates the document and request ID', async () => {
  for (const status of [403, 404, 409]) {
    const f = client((p, o) => { if (o.method === 'POST') throw Object.assign(new Error('denied'), { status }); });
    await f.client.load(id(1)); await assert.rejects(f.client.change('suspend', id(5))); assert.equal(f.client.pending, null);
  }
  const f = client(); await f.client.load(id(1));
  const doc = await f.client.exportOrganization(); assert.equal(doc.organization.id, id(1));
  const replayed = client((path, init) => path.endsWith('/export') ? { format: 'navyix-organization-export/1', requestId: id(999), organization: { id: id(1) }, members: [], projects: [] } : undefined);
  await replayed.client.load(id(1)); await assert.rejects(replayed.client.exportOrganization(), e => e.code === 'INVALID_LIFECYCLE_RESPONSE');
});
test('session change invalidates lifecycle context before any write', async () => {
  const f = client(); await f.client.load(id(1)); f.api.generation = 2;
  assert.throws(() => f.client.change('suspend', id(5)), e => e.code === 'STALE_CONTEXT');
  assert.equal(f.calls.filter(c => c.init.method === 'POST').length, 0);
});
