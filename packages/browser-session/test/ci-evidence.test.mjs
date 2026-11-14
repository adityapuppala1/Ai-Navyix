import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixture, org, project, requestId } from './support/fixtures.mjs';
import { CiEvidenceClient } from '../src/ci-client.mjs';
const base = `/api/browser/api/orgs/${org}/projects/${project}/ci`;
const reg = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

test('CI reads and writes go only to the fixed project routes with the server-held token', async () => {
  const f = fixture(), s = await f.login();
  for (const path of [`${base}/deliveries`, `${base}/deliveries/${reg}`, `${base}/registrations`]) assert.equal((await f.req(path, { headers: { cookie: s.sessionCookie } })).status, 200);
  assert.equal((await f.post(`${base}/registrations`, s.sessionCookie, { label: 'x' }, { 'x-navyix-csrf': s.details.csrfToken, 'idempotency-key': requestId })).status, 200);
  assert.equal((await f.post(`${base}/registrations/${reg}/revoke`, s.sessionCookie, {}, { 'x-navyix-csrf': s.details.csrfToken, 'idempotency-key': requestId })).status, 200);
  assert.deepEqual(f.calls.map(c => c.url.replace('https://api.navyix.test', '')), [`/v1/orgs/${org}/projects/${project}/ci/deliveries`,
    `/v1/orgs/${org}/projects/${project}/ci/deliveries/${reg}`, `/v1/orgs/${org}/projects/${project}/ci/registrations`,
    `/v1/orgs/${org}/projects/${project}/ci/registrations`, `/v1/orgs/${org}/projects/${project}/ci/registrations/${reg}/revoke`]);
  assert.ok(f.calls.every(c => c.init.headers.authorization === 'Bearer server-only-token'));
});
test('CI routes refuse queries, wrong methods, nested paths, missing CSRF, and never proxy machine ingestion', async () => {
  const f = fixture(), s = await f.login();
  for (const path of [`${base}/deliveries?limit=5`, `${base}/deliveries/${reg}/payload`, `${base}/registrations/${reg}`, `${base}/other`,
    `/api/browser/api/ci/orgs/${org}/registrations/${reg}/deliveries`]) assert.ok((await f.req(path, { headers: { cookie: s.sessionCookie } })).status >= 400, path);
  assert.equal((await f.post(`${base}/deliveries`, s.sessionCookie, {}, { 'x-navyix-csrf': s.details.csrfToken, 'idempotency-key': requestId })).status, 405);
  assert.equal((await f.post(`${base}/registrations`, s.sessionCookie, { label: 'x' }, { 'idempotency-key': requestId })).status, 403);
  assert.equal((await f.req(`${base}/deliveries`)).status, 401);
  assert.equal(f.calls.length, 0);
});

const workspace = (responses, calls = []) => ({ orgId: org, project: { id: project }, generation: 1, assertCurrent() {},
  request: async (path, init = {}) => { calls.push({ path, init }); const v = responses(path, init); if (v instanceof Error) throw v; return v; } });
const row = (over = {}) => ({ id: reg, deliveryId: requestId, registrationId: reg, source: 'fake-lab', signatureVerified: true, signedAt: new Date().toISOString(),
  receivedAt: new Date().toISOString(), payloadSha256: `sha256:${'a'.repeat(64)}`, association: 'matched', associationReasons: [], registrationState: 'active', runId: 'r', buildId: 'BLD-001', ...over });
test('client validates every record and labels the fake source as not independent', async () => {
  const ok = path => path.endsWith('/deliveries') ? { orgId: org, projectId: project, deliveries: [row()] } : { orgId: org, projectId: project, canManage: true, registrations: [{ id: reg, state: 'active', source: 'fake-lab' }] };
  const c = new CiEvidenceClient(workspace(ok));
  await c.load(); assert.equal(c.deliveries.length, 1); assert.equal(c.canManage, true);
  assert.deepEqual(CiEvidenceClient.source('fake-lab'), { label: 'FAKE LAB SOURCE', independent: false });
  assert.equal(CiEvidenceClient.source('__proto__').independent, false);
  for (const bad of [row({ source: 'github' }), row({ registrationState: 'deleted' }), row({ signatureVerified: false }), row({ payloadSha256: 'x' }), row({ association: 'verified' })]) {
    const b = new CiEvidenceClient(workspace(path => path.endsWith('/deliveries') ? { orgId: org, projectId: project, deliveries: [bad] } : ok(path)));
    await assert.rejects(b.load(), e => e.code === 'INVALID_RESPONSE');
  }
  const other = new CiEvidenceClient(workspace(path => ({ ...ok(path), projectId: reg })));
  await assert.rejects(other.load(), e => e.code === 'INVALID_RESPONSE');
});
test('client registration sends an idempotency key and requires a fake, one-time secret acknowledgement', async () => {
  const calls = [];
  const c = new CiEvidenceClient(workspace((_p, init) => ({ registrationId: reg, projectId: project, requestId: init.key, fake: true, signingSecret: 'nvci1_' + 'A'.repeat(43) }), calls), { uuid: () => requestId });
  const r = await c.register('Runner'); assert.equal(r.registrationId, reg); assert.equal(calls[0].init.key, requestId); assert.deepEqual(calls[0].init.body, { label: 'Runner' });
  const bad = new CiEvidenceClient(workspace(() => ({ registrationId: reg, projectId: project, requestId, fake: false, signingSecret: 'nvci1_' + 'A'.repeat(43) })), { uuid: () => requestId });
  await assert.rejects(bad.register('x'), e => e.code === 'UNCONFIRMED_ACK');
});
test('workbench sync publishes only the browser-safe CI client', async () => {
  const sync = await readFile(new URL('../../../scripts/sync-workbench.mjs', import.meta.url), 'utf8');
  assert.match(sync, /ci-client\.mjs/); assert.doesNotMatch(sync, /ci-route|ci-evidence\.mjs|ci-fake-source/);
});
