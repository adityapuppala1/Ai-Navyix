import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { CiEvidenceService, ciConfig, deriveSigningSecret, signDelivery, IngestLimiter, ciError, CI_LIMITS } from '../src/ci-evidence.mjs';
import { createCiEvidenceHandler, ciRoute } from '../src/ci-evidence-http.mjs';
import { FakeCiSource } from '../src/ci-fake-source.mjs';
import { ApiError } from '../src/errors.mjs';
import { WorkflowService } from '../src/service.mjs';

const org = '11111111-1111-4111-8111-111111111111', other = '99999999-9999-4999-8999-999999999999';
const project = '22222222-2222-4222-8222-222222222222', reg = '33333333-3333-4333-8333-333333333333';
const key = Buffer.alloc(32, 7), nonce = 'a'.repeat(64), now = Date.parse('2026-11-14T12:00:00Z');
const secret = deriveSigningSecret(key, org, reg, nonce);
const sha = 'a'.repeat(40), digest = `sha256:${'b'.repeat(64)}`;
const state = { id: project, builds: [{ id: 'BLD-001', artifactDigest: digest, environment: 'staging', commitSha: sha, builtAt: new Date(now - 60_000).toISOString() }],
  testCases: [{ id: 'TST-001', revision: 1 }] };
const payload = (over = {}) => ({ schemaVersion: 1, kind: 'navyix-ci-test-results', runId: 'ci-1', buildId: 'BLD-001', artifactDigest: digest, environment: 'staging', commitSha: sha,
  executedAt: new Date(now - 30_000).toISOString(), results: [{ testCaseId: 'TST-001', testCaseRevision: 1, status: 'passed' }], ...over });

function repository({ registrations = { [`${org}:${reg}`]: { nonce, fingerprint: createHash('sha256').update(secret).digest('hex') } } } = {}) {
  const calls = [], stored = new Map();
  return { calls, stored, async execute(principal, command, orgId, body, requestId) {
    calls.push({ principal, command, orgId, body, requestId });
    if (command === 'ingest.lookup') {
      const r = registrations[`${orgId}:${body.registrationId}`];
      if (!r) throw new ApiError(404, 'REGISTRATION_UNAVAILABLE', 'x');
      return { registrationId: body.registrationId, orgId, projectId: project, source: 'fake-lab', keyNonce: r.nonce, keyFingerprint: r.fingerprint, projectRevision: 7, project: state };
    }
    if (command === 'ingest') {
      const k = `${body.registrationId}:${body.deliveryId}`, prior = stored.get(k);
      if (prior) { if (prior.payloadSha256 !== body.payloadSha256) throw ciError({ code: 'NXC02' }); return { ...prior, duplicate: true }; }
      const row = { duplicate: false, recordId: '44444444-4444-4444-8444-444444444444', deliveryId: body.deliveryId, projectId: project, association: body.association, payloadSha256: body.payloadSha256 };
      stored.set(k, row); return row;
    }
    if (command === 'registration.create') return { orgId, projectId: body.projectId, registrationId: body.registrationId, source: body.source, label: body.label, state: 'active', keyNonce: body.keyNonce, requestId };
    if (command === 'evidence') return { deliveries: [] };
    return { orgId, command };
  } };
}
const service = (repo = repository(), clock = () => now, extra = {}) => new CiEvidenceService(repo, { config: { key, source: 'fake-lab', label: 'FAKE LAB SOURCE' }, clock, limiter: new IngestLimiter({ clock }), ...extra });
function signed(over = {}) {
  const body = Buffer.from(JSON.stringify(over.payload ?? payload())), deliveryId = over.deliveryId ?? '55555555-5555-4555-8555-555555555555';
  const timestamp = String(over.timestamp ?? Math.floor(now / 1000));
  return { orgId: over.orgId ?? org, registrationId: over.registrationId ?? reg, body: over.body ?? body,
    headers: { 'x-navyix-delivery': deliveryId, 'x-navyix-timestamp': timestamp, 'x-navyix-signature': over.signature ?? signDelivery(over.secret ?? secret, { timestamp, deliveryId, body }) } };
}

test('configuration: off by default, requires the API, only the fake source, refused in production, strong key', () => {
  assert.equal(ciConfig({}), null); assert.equal(ciConfig({ NAVYIX_CI_EVIDENCE_ENABLED: 'false' }), null);
  assert.throws(() => ciConfig({ NAVYIX_CI_EVIDENCE_ENABLED: 'yes' }), /true or false/);
  const ok = { NAVYIX_CI_EVIDENCE_ENABLED: 'true', NAVYIX_API_ENABLED: 'true', NAVYIX_CI_SOURCE: 'fake-lab', NAVYIX_CI_SIGNING_KEY: randomBytes(32).toString('base64url') };
  assert.equal(ciConfig(ok).fake, true);
  assert.throws(() => ciConfig({ ...ok, NAVYIX_API_ENABLED: 'false' }), /authenticated API/);
  assert.throws(() => ciConfig({ ...ok, NAVYIX_CI_SOURCE: 'github-actions' }), /no real CI provider/);
  assert.throws(() => ciConfig({ ...ok, NODE_ENV: 'production' }), /production/);
  for (const bad of ['', 'short', 'x'.repeat(42), '!'.repeat(50)]) assert.throws(() => ciConfig({ ...ok, NAVYIX_CI_SIGNING_KEY: bad }), /SIGNING_KEY/);
  // Weak keys fail closed even when long enough.
  for (const weak of ['A'.repeat(43), Buffer.alloc(32, 1).toString('base64url'), 'abababababababababababababababababababababab', Buffer.from('0123456789abcdef0123456789abcdef').toString('base64url')])
    assert.throws(() => ciConfig({ ...ok, NAVYIX_CI_SIGNING_KEY: weak }), /too weak|SIGNING_KEY/, weak);
  try { ciConfig({ ...ok, NAVYIX_CI_SIGNING_KEY: 'bad-secret-value' }); } catch (e) { assert.doesNotMatch(e.message, /bad-secret-value/); }
});
test('a correctly signed matching delivery is stored with provenance and is never independent', async () => {
  const repo = repository(), r = await service(repo).ingest(signed());
  assert.equal(r.duplicate, false); assert.equal(r.association, 'matched'); assert.equal(r.independent, false); assert.equal(r.sourceLabel, 'FAKE LAB SOURCE');
  const call = repo.calls.find(c => c.command === 'ingest');
  assert.equal(call.principal, null, 'machine ingestion binds no user identity');
  assert.equal(call.body.payloadSha256, `sha256:${createHash('sha256').update(signed().body).digest('hex')}`);
  assert.equal(call.body.signatureVerified, true); assert.equal(call.body.projectRevision, 7);
  assert.equal(call.body.signedAt, new Date(Math.floor(now / 1000) * 1000).toISOString());
});
test('authentication: wrong secret, other organization, unknown registration and tampered body all fail identically', async () => {
  const cases = [signed({ secret: deriveSigningSecret(key, org, reg, 'b'.repeat(64)) }), signed({ orgId: other }),
    signed({ registrationId: '66666666-6666-4666-8666-666666666666' }), { ...signed(), body: Buffer.from(JSON.stringify(payload({ runId: 'forged' }))) },
    signed({ signature: 'v1=' + '0'.repeat(64) }), signed({ signature: 'sha256=abc' })];
  for (const c of cases) await assert.rejects(service().ingest(c), e => e.status === 401 && e.code === 'SIGNATURE_INVALID');
});
test('a stored fingerprint that no longer matches the derived key (rotated master key) is refused and flagged', async () => {
  const repo = repository({ registrations: { [`${org}:${reg}`]: { nonce, fingerprint: 'f'.repeat(64) } } });
  await assert.rejects(service(repo).ingest(signed()), e => e.status === 401 && e.drift === true);
});
test('replay protection: timestamp window, idempotent duplicate, and a reused delivery ID with another payload', async () => {
  for (const ts of [Math.floor(now / 1000) - 301, Math.floor(now / 1000) + 301]) await assert.rejects(service().ingest(signed({ timestamp: ts })), e => e.code === 'SIGNATURE_EXPIRED');
  const s = service();
  assert.equal((await s.ingest(signed())).duplicate, false);
  assert.equal((await s.ingest(signed())).duplicate, true, 'same delivery ID + same digest is idempotent');
  await assert.rejects(s.ingest(signed({ payload: payload({ runId: 'ci-2' }) })), e => e.status === 409 && e.code === 'DELIVERY_REPLAY');
});
test('payload rules: size limit, org/project identifiers refused, unmatched deliveries are stored as unmatched', async () => {
  await assert.rejects(service().ingest({ ...signed(), body: Buffer.alloc(CI_LIMITS.payloadBytes + 1, 32) }), e => e.status === 413);
  await assert.rejects(service().ingest(signed({ payload: payload({ projectId: project }) })), e => e.status === 400 && /registration decides/.test(e.message));
  await assert.rejects(service().ingest(signed({ body: Buffer.from('{"a":') })), e => e.status === 400 || e.status === 401);
  const r = await service().ingest(signed({ payload: payload({ artifactDigest: `sha256:${'d'.repeat(64)}` }) }));
  assert.equal(r.association, 'unmatched'); assert.match(r.associationReasons.join(' '), /Artifact digest/); assert.equal(r.readinessEffect, 'none until it matches the project');
});
test('rate limit: per registration, globally and by concurrency; malformed headers are refused before any lookup', async () => {
  let t = now; const limiter = new IngestLimiter({ perKey: 2, global: 3, concurrent: 1, clock: () => t });
  const release = limiter.acquire('a'); assert.throws(() => limiter.acquire('b'), e => e.status === 429); release(); release();
  limiter.acquire('a')(); assert.throws(() => limiter.acquire('a'), e => e.status === 429 && e.retryAfter === 60);
  limiter.acquire('b')(); assert.throws(() => limiter.acquire('c'), e => e.status === 429);
  t += 61_000; limiter.acquire('a')();
  const repo = repository();
  await assert.rejects(service(repo).ingest({ ...signed(), headers: { ...signed().headers, 'x-navyix-delivery': 'nope' } }), e => e.status === 401);
  await assert.rejects(service(repo).ingest({ ...signed(), headers: { ...signed().headers, 'x-navyix-signature': ['v1=' + 'a'.repeat(64), 'v1=' + 'b'.repeat(64)] } }), e => e.status === 400);
  assert.equal(repo.calls.length, 0);
});
test('registration create returns the signing secret once (derived, not stored) and never sends it to the database', async () => {
  const repo = repository();
  const r = await service(repo).createRegistration({ issuer: 'i', subject: 's' }, org, project, { label: 'Lab runner' }, '77777777-7777-4777-8777-777777777777');
  const call = repo.calls[0];
  assert.equal(r.signingSecret, deriveSigningSecret(key, org, call.body.registrationId, call.body.keyNonce));
  assert.ok(!JSON.stringify(call).includes(r.signingSecret)); assert.equal(call.body.keyFingerprint, createHash('sha256').update(r.signingSecret).digest('hex'));
  assert.equal(r.keyNonce, undefined); assert.equal(r.fake, true);
  assert.match(r.ingestPath, new RegExp(`^/v1/ci/orgs/${org}/registrations/${call.body.registrationId}/deliveries$`));
  for (const bad of [{}, { label: '' }, { label: 'x'.repeat(81) }, { label: 'a\u0000b' }, { label: 'ok', projectId: other }])
    await assert.rejects(service(repo).createRegistration({ issuer: 'i', subject: 's' }, org, project, bad, '77777777-7777-4777-8777-777777777777'), e => e.status === 400);
});
test('error mapping never leaks database messages', () => {
  for (const [code, status] of [['42501', 404], ['NXC01', 404], ['NXC02', 409], ['NXC03', 429], ['NXC04', 403], ['NXC05', 409], ['NXC06', 409], ['22023', 400], ['40001', 409]]) {
    const e = ciError({ code: 'P2010', meta: { code, message: 'secret detail' } }); assert.equal(e.status, status); assert.doesNotMatch(e.message, /secret detail/);
  }
  assert.equal(ciError(new Error('x')), null);
});
test('readiness asks for CI evidence only after workflow access succeeds', async () => {
  const order = [];
  const workflow = new WorkflowService({ transaction: async (_c, fn) => fn({ actor: async () => { order.push('access'); return { userId: 'u', role: 'OWNER', active: true, organizationActive: true, userActive: true }; },
    projectMembership: async () => ({ active: true, role: 'OWNER' }), getProject: async () => ({ schemaVersion: 1, id: project, name: 'P', owner: 'o', environment: 'staging', revision: 1, requirements: [], designs: [], builds: [], testCases: [], reports: [] }) }) },
  { clock: () => now, ciEvidence: { evidenceFor: async () => { order.push('ci'); return []; } } });
  const a = await workflow.assess({ issuer: 'i', subject: 's' }, org, project, { stage: 'design' });
  assert.deepEqual(order, ['access', 'ci']); assert.deepEqual(a.ciEvidence, { considered: 0, cited: 0, independent: false });
});

// HTTP boundary through a real Node server; the fake source signs and posts exactly as a sender would.
async function serve(svc, authenticate = async h => { if (h !== 'Bearer ok') throw new ApiError(401, 'UNAUTHENTICATED', 'x'); return { issuer: 'i', subject: 's' }; }) {
  const errors = [];
  const handler = createCiEvidenceHandler({ service: svc, authenticate, onError: e => errors.push(e) });
  const server = createServer((req, res) => handler(req, res, () => { res.statusCode = 418; res.end(); }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${server.address().port}`, errors, close: () => new Promise(r => server.close(r)) };
}
test('HTTP ingest: fake source delivery accepted (202), duplicate 200, credentials/query/oversize refused, unrelated routes pass through', async () => {
  const s = await serve(service(repository(), () => Date.now()));
  try {
    const source = new FakeCiSource({ apiOrigin: s.origin });
    assert.equal(source.label, 'FAKE LAB SOURCE');
    const p = payload({ executedAt: new Date(Date.now() - 1000).toISOString() });
    const first = await source.deliver({ orgId: org, registrationId: reg, secret, payload: p, deliveryId: '55555555-5555-4555-8555-555555555555' });
    assert.equal(first.status, 202, JSON.stringify(first.value)); assert.equal(first.value.independent, false);
    assert.equal((await source.deliver({ orgId: org, registrationId: reg, secret, payload: p, deliveryId: '55555555-5555-4555-8555-555555555555' })).status, 200);
    const r = source.request({ orgId: org, registrationId: reg, secret, payload: p });
    for (const [extra, status] of [[{ authorization: 'Bearer ok' }, 400], [{ cookie: 'a=b' }, 400], [{ 'content-type': 'text/plain' }, 415]])
      assert.equal((await fetch(r.url, { method: 'POST', headers: { ...r.headers, ...extra }, body: r.body })).status, status);
    assert.equal((await fetch(r.url + '?x=1', { method: 'POST', headers: r.headers, body: r.body })).status, 400);
    assert.equal((await fetch(r.url, { method: 'POST', headers: r.headers, body: Buffer.alloc(CI_LIMITS.payloadBytes + 10, 32) })).status, 413);
    assert.equal((await fetch(r.url, { method: 'GET' })).status, 405);
    const bad = await source.deliver({ orgId: org, registrationId: reg, secret: 'nvci1_wrong', payload: p });
    assert.equal(bad.status, 401); assert.equal(bad.value.error.code, 'SIGNATURE_INVALID');
    assert.equal((await fetch(`${s.origin}/v1/orgs/${org}/projects`)).status, 418, 'unrelated routes fall through');
    assert.equal((await fetch(`${s.origin}/v1/ci/anything`)).status, 404);
    assert.ok(!JSON.stringify(s.errors).includes(secret));
  } finally { await s.close(); }
});
test('HTTP management routes need authentication, fixed methods and no query data', async () => {
  const s = await serve(service());
  try {
    const base = `${s.origin}/v1/orgs/${org}/projects/${project}/ci`;
    assert.equal((await fetch(`${base}/deliveries`)).status, 401);
    assert.equal((await fetch(`${base}/deliveries`, { headers: { authorization: 'Bearer ok' } })).status, 200);
    assert.equal((await fetch(`${base}/deliveries?limit=5`, { headers: { authorization: 'Bearer ok' } })).status, 400);
    assert.equal((await fetch(`${base}/deliveries`, { method: 'POST', headers: { authorization: 'Bearer ok' } })).status, 405);
    const created = await fetch(`${base}/registrations`, { method: 'POST', headers: { authorization: 'Bearer ok', 'content-type': 'application/json', 'idempotency-key': '77777777-7777-4777-8777-777777777777' }, body: JSON.stringify({ label: 'Lab' }) });
    assert.equal(created.status, 201); assert.match((await created.json()).signingSecret, /^nvci1_/);
    assert.equal((await fetch(`${base}/nope`, { headers: { authorization: 'Bearer ok' } })).status, 404);
  } finally { await s.close(); }
});
test('route table and the fake source refuse non-local origins', () => {
  assert.equal(ciRoute('/v1/orgs/x/projects'), null);
  assert.equal(ciRoute(`/v1/ci/orgs/${org}/registrations/${reg}/deliveries`).kind, 'ingest');
  assert.equal(ciRoute(`/v1/orgs/${org}/projects/${project}/ci/registrations/${reg}/revoke`).kind, 'revoke');
  assert.throws(() => new FakeCiSource({ apiOrigin: 'https://api.github.com' }), /local API origin/);
});
test('API wiring: opt-in flag, requires the API, guarded runtime check, mounted before the workflow handler', async () => {
  const main = await readFile(new URL('../../../apps/api/src/main.ts', import.meta.url), 'utf8');
  assert.match(main, /NAVYIX_CI_EVIDENCE_ENABLED must be true or false/);
  assert.match(main, /if \(ciEnabled === 'true' && enabled !== 'true'\) throw new Error/);
  assert.match(main, /await ciRepository\.assertRuntime\(\);/);
  assert.ok(main.indexOf('createCiEvidenceHandler') < main.indexOf('createHttpHandler'));
});

test('unverified junk never consumes the verified per-registration or global budget, and cannot hold verified slots', async () => {
  const verified = new IngestLimiter({ perKey: 2, global: 3, concurrent: 1, clock: () => now });
  const s = service(repository(), () => now, { limiter: verified, unverified: new IngestLimiter({ perKey: 1000, global: 1000, concurrent: 100, clock: () => now }) });
  for (let i = 0; i < 50; i++) await assert.rejects(s.ingest({ ...signed({ signature: 'v1=' + '0'.repeat(64) }), address: '10.0.0.9' }), e => e.status === 401);
  assert.equal(verified.all.length, 0, 'nothing charged to the verified budget before the signature verifies');
  assert.equal((await s.ingest(signed())).duplicate, false, 'a genuine sender still gets through');
  assert.equal(verified.active, 0, 'verified slot released');
});
test('unverified budget is per client address, bounded overall and released after each request', async () => {
  const s = service();
  const held = Array.from({ length: 4 }, () => s.admit('203.0.113.5'));
  assert.throws(() => s.admit('203.0.113.5'), e => e.status === 429, 'per-address concurrency');
  const other = s.admit('203.0.113.6'); other();
  held.forEach(r => r());
  s.admit('203.0.113.5')();
  assert.equal(s.unverified.active, 0);
});
test('a concurrent identical delivery that hits a serialization conflict is retried into the documented duplicate', async () => {
  const repo = repository(); const real = repo.execute; let conflicts = 1;
  repo.execute = async (...a) => { if (a[1] === 'ingest' && conflicts-- > 0) throw ciError({ code: '40001' }); return real.apply(repo, a); };
  assert.equal((await service(repo).ingest(signed())).duplicate, false);
  assert.equal(repo.calls.filter(c => c.command === 'ingest').length, 1);
});
test('replayed registration without key material returns no signing key', async () => {
  const repo = repository(); const real = repo.execute;
  repo.execute = async (...a) => { const r = await real.apply(repo, a); if (a[1] === 'registration.create') delete r.keyNonce; return r; };
  const r = await service(repo).createRegistration({ issuer: 'i', subject: 's' }, org, project, { label: 'x' }, '77777777-7777-4777-8777-777777777777');
  assert.equal(r.signingSecret, undefined); assert.equal(r.signingSecretAvailable, false);
});
