import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createAiHandler, aiRoute } from '../src/ai-http.mjs';
import { ApiError } from '../src/errors.mjs';
const org = '11111111-1111-4111-8111-111111111111', project = '22222222-2222-4222-8222-222222222222', id = '44444444-4444-4444-8444-444444444444', key = '33333333-3333-4333-8333-333333333333';
async function fixture(run, { fail } = {}) {
  const calls = [];
  const service = Object.fromEntries(['status', 'approvals', 'createApproval', 'revokeApproval', 'runs', 'run', 'startRun', 'decide']
    .map(name => [name, async (...args) => { calls.push({ name, args }); if (fail) throw fail; return { ok: true }; }]));
  const h = createAiHandler({ service, authenticate: async header => { if (header !== 'Bearer signed') throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in'); return { issuer: 'https://issuer.test', subject: 'caller' }; } });
  const server = createServer((req, res) => h(req, res, () => { res.statusCode = 404; res.end('unrelated'); }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const send = (path, method = 'GET', value, headers = {}) => fetch(origin + path, { method, headers: { authorization: 'Bearer signed', 'content-type': 'application/json', 'idempotency-key': key, ...headers },
    ...(value !== undefined ? { body: typeof value === 'string' ? value : JSON.stringify(value) } : {}) });
  try { await run({ send, calls }); } finally { server.closeAllConnections(); await new Promise(r => server.close(r)); }
}
const base = `/v1/orgs/${org}/ai`;
test('route table maps only the fixed AI routes', () => {
  assert.deepEqual(aiRoute(`${base}/status`), { orgId: org, kind: 'status', method: 'GET' });
  assert.equal(aiRoute(`${base}/approvals/${id}/revoke`).kind, 'approval.revoke');
  assert.equal(aiRoute(`${base}/projects/${project}/runs/${id}/decisions`).kind, 'decision');
  for (const path of [`${base}/prompt`, `${base}/approvals/${id}`, `${base}/projects/${project}/runs/${id}/apply`, `/v1/orgs/${org}/projects`]) assert.equal(aiRoute(path), null);
});
test('requests reach the correct service operation with path IDs and the request ID', () => fixture(async ({ send, calls }) => {
  assert.equal((await send(`${base}/status`)).status, 200);
  assert.equal((await send(`${base}/approvals?projectId=${project}`)).status, 200);
  assert.equal((await send(`${base}/approvals`, 'POST', { projectId: project })).status, 201);
  assert.equal((await send(`${base}/approvals/${id}/revoke`, 'POST', {})).status, 200);
  assert.equal((await send(`${base}/projects/${project}/runs`)).status, 200);
  assert.equal((await send(`${base}/projects/${project}/runs`, 'POST', { purpose: 'gap_review' })).status, 201);
  assert.equal((await send(`${base}/projects/${project}/runs/${id}`)).status, 200);
  assert.equal((await send(`${base}/projects/${project}/runs/${id}/decisions`, 'POST', { itemId: 'S1' })).status, 201);
  assert.deepEqual(calls.map(c => c.name), ['status', 'approvals', 'createApproval', 'revokeApproval', 'runs', 'startRun', 'run', 'decide']);
  assert.deepEqual(calls[1].args.slice(1), [org, { projectId: project }]);
  assert.deepEqual(calls[5].args.slice(1), [org, project, { purpose: 'gap_review' }, key]);
  assert.deepEqual(calls[7].args.slice(1), [org, project, id, { itemId: 'S1' }, key]);
}));
test('methods, queries, size, media type and authentication are enforced before the service', () => fixture(async ({ send, calls }) => {
  assert.equal((await send(`/v1/orgs/${org}/projects`)).status, 404);
  assert.equal((await send(`${base}/status`, 'POST', {})).status, 405);
  assert.equal((await send(`${base}/projects/${project}/runs/${id}`, 'POST', {})).status, 405);
  assert.equal((await send(`${base}/status?x=1`)).status, 400);
  assert.equal((await send(`${base}/projects/${project}/runs?purpose=gap_review`, 'POST', {})).status, 400);
  assert.equal((await send(`${base}/projects/${project}/runs`, 'POST', { note: 'x'.repeat(9000) })).status, 413);
  assert.equal((await send(`${base}/projects/${project}/runs`, 'POST', '{}', { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await send(`${base}/status`, 'GET', undefined, { authorization: 'Bearer forged' })).status, 401);
  assert.equal(calls.length, 0);
}));
test('service errors keep their status; unknown errors become a non-leaking 503', async () => {
  await fixture(async ({ send }) => {
    const r = await send(`${base}/projects/${project}/runs`, 'POST', {});
    assert.equal(r.status, 429); assert.equal((await r.json()).error.code, 'BUDGET_EXCEEDED');
  }, { fail: new ApiError(429, 'BUDGET_EXCEEDED', 'Budget') });
  await fixture(async ({ send }) => {
    const r = await send(`${base}/status`); const text = await r.text();
    assert.equal(r.status, 503); assert.ok(!text.includes('postgres://'));
  }, { fail: new Error('postgres://user:secret@db') });
});
