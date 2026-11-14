import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createLifecycleHandler, lifecycleRoute } from '../src/lifecycle-http.mjs';
import { ApiError } from '../src/errors.mjs';
const org = '11111111-1111-4111-8111-111111111111', user = '22222222-2222-4222-8222-222222222222', key = '33333333-3333-4333-8333-333333333333';
async function fixture(run) {
  const calls = [];
  const service = Object.fromEntries(['members', 'usage', 'changeMember', 'exportOrganization', 'requestDeletion', 'cancelDeletion', 'requestErasure', 'cancelErasure']
    .map(name => [name, async (...args) => { calls.push({ name, args }); return { ok: true }; }]));
  const h = createLifecycleHandler({ service, authenticate: async header => { if (header !== 'Bearer signed') throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in'); return { issuer: 'https://issuer.test', subject: 'caller' }; } });
  const server = createServer((req, res) => h(req, res, () => { res.statusCode = 404; res.end('unrelated'); }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const send = (path, method = 'GET', value, headers = {}) => fetch(origin + path, { method, headers: { authorization: 'Bearer signed', 'content-type': 'application/json', 'idempotency-key': key, ...headers },
    ...(value !== undefined ? { body: typeof value === 'string' ? value : JSON.stringify(value) } : {}) });
  try { await run({ send, calls, service }); } finally { server.closeAllConnections(); await new Promise(r => server.close(r)); }
}
const base = `/v1/orgs/${org}/lifecycle`;
test('routes reach the correct service operation with path IDs, never body IDs', () => fixture(async ({ send, calls }) => {
  assert.equal((await send(`${base}/members?limit=10`)).status, 200);
  assert.equal((await send(`${base}/usage`)).status, 200);
  for (const action of ['suspend', 'reactivate', 'remove']) assert.equal((await send(`${base}/members/${user}/${action}`, 'POST', { expectedRevision: 0 })).status, 200);
  assert.equal((await send(`${base}/export`, 'POST', {})).status, 200);
  assert.equal((await send(`${base}/deletion-requests`, 'POST', { reason: 'x', confirmSlug: 'a' })).status, 201);
  assert.equal((await send(`${base}/deletion-requests/${user}/cancel`, 'POST', {})).status, 200);
  assert.deepEqual(calls.map(c => c.name), ['members', 'usage', 'changeMember', 'changeMember', 'changeMember', 'exportOrganization', 'requestDeletion', 'cancelDeletion']);
  assert.deepEqual(calls[0].args.slice(1), [org, { limit: 10 }]);
  assert.deepEqual(calls[2].args.slice(1), [org, user, 'suspend', { expectedRevision: 0 }, key]);
}));
test('unrelated routes pass through; GET cannot change state; POST cannot list', () => fixture(async ({ send, calls }) => {
  assert.equal((await send(`/v1/orgs/${org}/projects`)).status, 404);
  assert.equal((await send(`${base}/members/${user}/suspend`)).status, 405);
  assert.equal((await send(`${base}/export`)).status, 405);
  assert.equal((await send(`${base}/usage`, 'POST', {})).status, 405);
  assert.equal(calls.length, 0);
}));
test('authentication failure prevents any service call', () => fixture(async ({ send, calls }) => {
  assert.equal((await send(`${base}/usage`, 'GET', undefined, { authorization: 'Bearer forged' })).status, 401);
  assert.equal(calls.length, 0);
}));
test('queries are bounded and write data cannot be put in URLs', () => fixture(async ({ send, calls }) => {
  for (const q of ['?limit=0', '?limit=51', '?limit=1&limit=2', '?role=OWNER']) assert.equal((await send(`${base}/members${q}`)).status, 400, q);
  assert.equal((await send(`${base}/usage?limit=5`)).status, 400);
  assert.equal((await send(`${base}/export?x=1`, 'POST', {})).status, 400);
  assert.equal(calls.length, 0);
}));
test('malformed, oversized or non-JSON bodies never reach the service', () => fixture(async ({ send, calls }) => {
  const path = `${base}/members/${user}/remove`;
  assert.equal((await send(path, 'POST', '{oops')).status, 400);
  assert.equal((await send(path, 'POST', 'x'.repeat(4097))).status, 413);
  assert.equal((await send(path, 'POST', '{}', { 'content-type': 'text/plain' })).status, 415);
  assert.equal(calls.length, 0);
}));
test('unexpected errors are redacted and keep the uncertain-write message', () => fixture(async ({ send, service }) => {
  service.exportOrganization = async () => { throw new Error('postgres://user:secret@db'); };
  const r = await send(`${base}/export`, 'POST', {});
  assert.equal(r.status, 503); assert.doesNotMatch(await r.text(), /postgres|secret/);
  service.usage = async () => { throw new ApiError(409, 'LAST_OWNER', 'keep an owner'); };
  assert.equal((await send(`${base}/usage`)).status, 409);
}));
test('route table rejects unknown actions, malformed IDs and extra path segments', () => {
  assert.equal(lifecycleRoute(`${base}/members/${user}/promote`), null);
  assert.equal(lifecycleRoute(`${base}/members/${user}/suspend/extra`), null);
  assert.equal(lifecycleRoute(`/v1/orgs/not-a-uuid/lifecycle/usage`), null);
  assert.deepEqual(lifecycleRoute(`${base}/usage`), { orgId: org, kind: 'usage', method: 'GET' });
});

test('restore, ownership transfer and erasure routes reach their service operations with path IDs', () => fixture(async ({ send, calls }) => {
  for (const action of ['restore', 'transfer-ownership']) assert.equal((await send(`${base}/members/${user}/${action}`, 'POST', { expectedRevision: 1 })).status, 200);
  assert.equal((await send(`${base}/members/${user}/erasure-requests`, 'POST', { expectedRevision: 1, reason: 'left' })).status, 201);
  assert.equal((await send(`${base}/erasure-requests/${user}/cancel`, 'POST', {})).status, 200);
  assert.deepEqual(calls.map(c => c.name), ['changeMember', 'changeMember', 'requestErasure', 'cancelErasure']);
  assert.deepEqual(calls[1].args.slice(1), [org, user, 'transfer-ownership', { expectedRevision: 1 }, key]);
  assert.deepEqual(calls[2].args.slice(1), [org, user, { expectedRevision: 1, reason: 'left' }, key]);
  assert.deepEqual(calls[3].args.slice(1), [org, user, {}, key]);
  assert.equal((await send(`${base}/members/${user}/erasure-requests`)).status, 405);
  assert.equal(lifecycleRoute(`${base}/erasure-requests/${user}`), null);
  assert.equal(lifecycleRoute(`${base}/members/${user}/promote-owner`), null);
}));
test('a paged export larger than 3.5 MB is returned intact as JSON', () => fixture(async ({ send, service }) => {
  const doc = { format: 'navyix-organization-export/2', projects: Array.from({ length: 8 }, (_, i) => ({ id: i, pad: 'y'.repeat(500_000) })) };
  service.exportOrganization = async () => doc;
  const r = await send(`${base}/export`, 'POST', {});
  const text = await r.text();
  assert.equal(r.status, 200); assert.ok(Buffer.byteLength(text) > 3_500_000); assert.deepEqual(JSON.parse(text), doc);
}));
