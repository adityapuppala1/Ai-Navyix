import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, org, project, requestId } from './support/fixtures.mjs';
import { aiProxyTarget } from '../src/ai-route.mjs';
import { AiClient, checkRun } from '../src/ai-client.mjs';
const run = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const base = `/api/browser/api/orgs/${org}/ai`;
const target = (path, method = 'GET') => aiProxyTarget(new URL('https://navyix.test' + path), method);

test('proxy allowlist maps only fixed AI routes with the right method', () => {
  assert.equal(target(`${base}/status`), `/v1/orgs/${org}/ai/status`);
  assert.equal(target(`${base}/approvals?projectId=${project}`), `/v1/orgs/${org}/ai/approvals?projectId=${project}`);
  assert.equal(target(`${base}/approvals`, 'POST'), `/v1/orgs/${org}/ai/approvals`);
  assert.equal(target(`${base}/approvals/${run}/revoke`, 'POST'), `/v1/orgs/${org}/ai/approvals/${run}/revoke`);
  assert.equal(target(`${base}/projects/${project}/runs`, 'POST'), `/v1/orgs/${org}/ai/projects/${project}/runs`);
  assert.equal(target(`${base}/projects/${project}/runs/${run}`), `/v1/orgs/${org}/ai/projects/${project}/runs/${run}`);
  assert.equal(target(`${base}/projects/${project}/runs/${run}/decisions`, 'POST'), `/v1/orgs/${org}/ai/projects/${project}/runs/${run}/decisions`);
  for (const path of [`${base}/prompt`, `${base}/projects/${project}/runs/${run}/apply`, `${base}/approvals/${run}`]) assert.equal(target(path, 'POST'), null);
  for (const [path, method] of [[`${base}/status`, 'POST'], [`${base}/approvals/${run}/revoke`, 'GET'], [`${base}/projects/${project}/runs/${run}`, 'POST'], [`${base}/projects/${project}/runs/${run}/decisions`, 'GET']])
    assert.throws(() => target(path, method), e => e.status === 405);
  for (const path of [`${base}/status?x=1`, `${base}/approvals?projectId=x`, `${base}/approvals?projectId=${project}&projectId=${project}`, `${base}/projects/${project}/runs?prompt=hi`])
    assert.throws(() => target(path), e => e.status === 400);
  assert.throws(() => target(`${base}/approvals?projectId=${project}`, 'POST'), e => e.status === 400);
});
test('AI writes need the session, same origin, CSRF and a request ID; a 429 budget refusal is forwarded', async () => {
  const sent = [];
  const f = fixture({ fetcher: async (url, init) => { sent.push({ url, init }); return Response.json({ error: { code: 'BUDGET_EXCEEDED' } }, { status: 429 }); } }); const l = await f.login();
  const path = `${base}/projects/${project}/runs`;
  assert.equal((await f.req(`${base}/status`)).status, 401);
  assert.equal((await f.post(path, l.sessionCookie, {}, { 'idempotency-key': requestId })).status, 403);
  assert.equal((await f.post(path, l.sessionCookie, {}, { 'x-navyix-csrf': l.details.csrfToken })).status, 400);
  assert.equal(sent.length, 0, "nothing is forwarded without session, CSRF and request ID");
  const r = await f.post(path, l.sessionCookie, { purpose: 'gap_review' }, { 'x-navyix-csrf': l.details.csrfToken, 'idempotency-key': requestId });
  assert.equal(r.status, 429);
  assert.equal(sent.length, 1); assert.equal(sent[0].init.headers.authorization, 'Bearer server-only-token');
  for (const [status, expected] of [[503, 502], [500, 502]]) {
    const g = fixture({ fetcher: async () => Response.json({ error: { code: 'X' } }, { status }) }); const m = await g.login();
    assert.equal((await g.post(path, m.sessionCookie, {}, { 'x-navyix-csrf': m.details.csrfToken, 'idempotency-key': requestId })).status, expected);
  }
});

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const draft = (extra = {}) => ({ id: id(9), purpose: 'gap_review', status: 'completed', provider: 'fake', model: 'navyix-fake-deterministic-1', issues: [], sourceRefs: [], decisions: [],
  output: { format: 'navyix-ai-draft/1', draft: true, executedEvidence: false, appliesChanges: false, fake: true,
    suggestions: [{ id: 'S1', kind: 'missing_test', title: 't', rationale: 'r', citations: [{ recordId: 'REQ-001', revision: 1 }], proposedRequirement: null }] }, ...extra });
function client(custom) {
  const calls = []; let i = 100;
  const api = { authenticated: true, generation: 1, uuid: () => id(i++), request: async (path, init = {}) => {
    calls.push({ path, init });
    if (custom) { const value = await custom(path, init); if (value !== undefined) return value; }
    if (path.endsWith('/ai/status')) return { orgId: id(1), enabled: true, provider: 'fake', model: 'navyix-fake-deterministic-1', fake: true, regions: ['local'], usage: { requests: 0, tokens: 0 }, limits: { dailyRequests: 5, dailyTokens: 100000 } };
    if (path.includes('/projects?limit')) return { projects: [{ id: id(2), name: 'P' }] };
    if (path.endsWith(`/projects/${id(2)}`)) return { id: id(2), revision: 3, owner: 'Team', requirements: [], assessments: [] };
    if (path.includes('/ai/approvals?')) return { actorRole: 'OWNER', approvals: [{ id: id(3), projectId: id(2), state: 'active' }] };
    if (path.endsWith('/runs') && init.method !== 'POST') return { projectRole: 'OWNER', runs: [] };
    if (path.endsWith('/runs')) return { replayed: false, run: draft() };
    if (path.endsWith('/commands')) return { projectId: id(2), revision: 4, requestId: init.key };
    return { orgId: id(1), requestId: init.key };
  } };
  return { api, calls, client: new AiClient(api) };
}
test('client loads status, keeps the retry key for an unconfirmed run, and sends no free-form prompt', async () => {
  let first = true;
  const f = client((path, init) => { if (init.method === 'POST' && first) { first = false; throw Object.assign(new Error('network'), { code: 'NETWORK_UNCONFIRMED' }); } });
  await f.client.load(id(1)); await f.client.selectProject(id(2));
  await assert.rejects(f.client.startRun({ purpose: 'gap_review', approvalId: id(3), note: '  check  ' }));
  const original = structuredClone(f.calls.at(-1));
  assert.deepEqual(original.init.body, { purpose: 'gap_review', approvalId: id(3), note: 'check' });
  assert.ok(f.client.pending);
  await assert.rejects(f.client.load(id(1)), e => e.code === 'PENDING_CHANGE');
  const r = await f.client.retry(); assert.equal(r.run.status, 'completed'); assert.deepEqual(f.calls.at(-1), original); assert.equal(f.client.pending, null);
});
test('a disabled server (404 status) is shown as unavailable; malformed drafts are refused', async () => {
  const off = client(path => { if (path.endsWith('/ai/status')) throw Object.assign(new Error('nf'), { status: 404 }); });
  assert.equal(await off.client.load(id(1)), null); assert.match(off.client.unavailable, /not enabled/);
  assert.throws(() => checkRun(draft({ output: { ...draft().output, executedEvidence: true } })), e => e.code === 'INVALID_AI_RESPONSE');
  assert.throws(() => checkRun(draft({ output: { ...draft().output, suggestions: [{ ...draft().output.suggestions[0], citations: [] }] } })), e => e.code === 'INVALID_AI_RESPONSE');
  assert.throws(() => checkRun(draft({ status: 'failed' })), e => e.code === 'INVALID_AI_RESPONSE');
  assert.equal(checkRun(draft({ status: 'rejected', output: null })).status, 'rejected');
});
test('accepted suggestions are saved only through the ordinary requirement.add command with the current revision', async () => {
  const f = client();
  await f.client.load(id(1)); await f.client.selectProject(id(2));
  await f.client.addRequirement({ title: 'T', acceptance: 'A' });
  const call = f.calls.at(-1);
  assert.equal(call.path, `api/orgs/${id(1)}/projects/${id(2)}/commands`);
  assert.deepEqual(call.init.body, { type: 'requirement.add', input: { title: 'T', acceptance: 'A', owner: 'Team' }, expectedRevision: 3 });
});
